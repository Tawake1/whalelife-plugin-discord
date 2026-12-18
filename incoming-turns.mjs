/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
export const defaultQuietMs = 1500;
export const minQuietMs = 100;
export const maxQuietMs = 5000;

// Each connection owns its timers and channel handles. Order admission per peer, never across peers.
export function incomingTurns(handle, signal, report) {
  const collecting = new Map();
  const admission = new Map();
  const live = new Map();
  const pendingIds = new Set();
  const processing = new Map();
  // Only waiting items are mutable. Nothing already submitted can run twice on edit.
  const waiting = new Map();
  const deleted = new Set();
  signal.addEventListener('abort', () => {
    for (const batch of collecting.values()) clearTimeout(batch.deadline);
    processing.clear();
    collecting.clear();
    for (const batch of new Set(waiting.values())) {
      clearTimeout(batch.timer);
      batch.release?.();
    }
    waiting.clear();
    deleted.clear();
    pendingIds.clear();
    live.clear();
  }, {once:true});

  function finish(item, result) {
    // Keep the image fallback context until the whole turn settles, including after an append.
    // Admission must stay open to supplements while proactive actions wait for delivery.
    const {peer} = item.input;
    processing.set(peer,(processing.get(peer) ?? 0)+1);
    void Promise.resolve(result).then(receipt => item.finished(receipt))
      .catch(report).finally(() => {
        const count=processing.get(peer);
        if (count>1) processing.set(peer,count-1);
        else processing.delete(peer);
        pendingIds.delete(item.input.messageId);
        item.cleanup();
      });
  }

  async function open(item, peer, remember) {
    const turn = await handle().openTurn(item.input, {signal});
    item.admitted?.(turn.sessionId);
    const result = turn.result();
    const current = {turn, result, sender:item.input.sender};
    if (remember && !turn.duplicate) live.set(peer, current);
    const clear = () => { if (live.get(peer) === current) live.delete(peer); };
    void result.then(clear, clear);
    finish(item, result);
    return turn.duplicate ? undefined : current;
  }

  async function append(current, item) {
    const {status} = await current.turn.append(item.input);
    if (status === 'accepted' || status === 'duplicate') {
      finish(item, current.result);
      return true;
    }
    if (status !== 'closed' && status !== 'full') throw Error('宿主取消了本轮输入');
    return false;
  }

  function discard(item, error) {
    pendingIds.delete(item.input.messageId);
    item.cleanup();
    if (error) report(error);
  }

  // Reserve all supplements in arrival order before waiting on any member's receipt.
  // A closed/full turn returns the remaining messages for admission in the next one.
  async function privateTurn(peer, items) {
    let remaining = items;
    while (remaining.length) {
      const [first, ...rest] = remaining;
      remaining = rest;
      let current;
      try { current = await open(first, peer, false); }
      catch (error) { discard(first, error); }
      if (!current) continue;
      const accepted = await Promise.all(rest.map(async item => {
        try { return await append(current, item); }
        catch (error) { discard(item, error); return true; }
      }));
      try { await current.turn.closeInput(); } catch (error) { report(error); }
      remaining = rest.filter((_, i) => !accepted[i]);
    }
  }

  async function submit(peer, items, mode) {
    const group = mode === 'quiet' && typeof handle().openTurn === 'function';
    const question = group ? items.map(item => item.question).filter(Boolean).join('\n').slice(-16000) : '';
    let ready = [];
    let bytes = 0, imageCount = 0, characters = 0;
    for (const item of items) {
      try {
        signal.throwIfAborted();
        if (!await item.prepare(question)) { discard(item); continue; }
        if (group) {
          const size = (item.input.images ?? []).reduce((total, image) => total + image.data.byteLength, 0);
          const pictures = item.input.images?.length ?? 0;
          // Use the host turn limits so a large member cannot be overtaken by a smaller one.
          if (ready.length && (bytes + size > 16 * 1024 * 1024 || imageCount + pictures > 16 ||
              characters + item.input.text.length > 128000 || ready.length >= 128)) {
            await privateTurn(peer, ready);
            ready = [];
            bytes = imageCount = characters = 0;
          }
          ready.push(item);
          bytes += size;
          imageCount += pictures;
          characters += item.input.text.length;
        } else if (mode === 'live' && typeof handle().openTurn === 'function') {
          const current = live.get(peer);
          if (current?.sender === item.input.sender && await append(current, item)) continue;
          live.delete(peer);
          await open(item, peer, true);
        } else {
          live.delete(peer);
          if (item.admitted && typeof handle().openTurn === 'function') {
            const single = await open(item, peer, false);
            try { await single?.turn.closeInput(); } catch (error) { report(error); }
          } else finish(item, handle().receive(item.input, {signal}));
        }
      } catch (error) { discard(item, error); }
    }
    if (ready.length) await privateTurn(peer, ready);
  }

  function queue(peer, items, mode, hold) {
    const previous = admission.get(peer) ?? Promise.resolve();
    const ready = hold ? Promise.all([previous,hold]) : previous;
    const next = ready.then(() => {
      if (items.length && !signal.aborted) return submit(peer, items, mode);
    }).catch(report);
    admission.set(peer, next);
    void next.then(() => { if (admission.get(peer) === next) admission.delete(peer); });
  }

  function flush(batch) {
    clearTimeout(batch.timer);
    clearTimeout(batch.deadline);
    for (const item of batch.items) waiting.delete(item.input.messageId);
    if (batch.release) return batch.release();
    if (collecting.get(batch.peer) !== batch) return;
    collecting.delete(batch.peer);
    if (batch.items.length) queue(batch.peer, batch.items, 'quiet');
  }

  function schedule(batch) {
    clearTimeout(batch.timer);
    batch.timer = setTimeout(() => flush(batch), batch.delay);
  }

  return {
    busy: peer => collecting.has(peer) || admission.has(peer) || processing.has(peer),
    revise(id, channel, guild, patch) {
      const batch = waiting.get(id);
      if (!batch) return;
      const index = batch.items.findIndex(row => row.input.messageId === id);
      const item = batch.items[index];
      if (!item || item.channel !== channel || item.guild !== guild) return;
      if (patch) {
        const next = item.edit?.(patch);
        if (next === undefined) return;
        if (next) {
          batch.items[index] = next;
          if (!batch.release) schedule(batch);
          return;
        }
      }
      batch.items.splice(index,1);
      waiting.delete(id);
      pendingIds.delete(id);
      deleted.add(id);
      if (deleted.size > 512) deleted.delete(deleted.values().next().value);
      if (!batch.items.length) flush(batch);
    },
    add(item, mode, delay) {
      const {peer, messageId} = item.input;
      if (signal.aborted || pendingIds.has(messageId) || deleted.has(messageId)) return;
      pendingIds.add(messageId);
      const batch = collecting.get(peer);
      if (mode !== 'quiet') {
        if (batch) flush(batch);
        if (item.guild && delay > 0) {
          // A fixed window per message keeps chatty users from delaying other senders.
          const hold = Promise.withResolvers();
          const slot = {items:[item], delay, release:hold.resolve};
          waiting.set(messageId,slot);
          schedule(slot);
          queue(peer,slot.items,mode,hold.promise);
        } else queue(peer, [item], mode);
        return;
      }
      const group = batch ?? {peer,items:[]};
      // Edits and new messages reset only the silence window, never this deadline.
      if (!batch) group.deadline=setTimeout(()=>flush(group),15000);
      group.delay = delay;
      collecting.set(peer, group);
      group.items.push(item);
      waiting.set(messageId,group);
      if (group.items.length>=32) flush(group);
      else schedule(group);
    }
  };
}
