/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */

// Keep timestamps private to this turn. Only durations and fixed categories
// reach diagnostics. Parallel work (early STT, playback probes) is never added up.
export function turnClock(trace,metrics,lastVoice,clock=()=>performance.now()) {
  const closed=clock();
  const ms=(start,end=clock())=>Math.max(0,Math.round(end-start));
  const data=trace.timing={};
  if (lastVoice!==undefined) data.pause=ms(lastVoice,closed);
  let reply,tts,decoded,done=false;
  return {
    data,
    queued(){ data.queue=ms(closed); },
    async measure(key,task) {
      const start=clock();
      try { return await task(); }
      finally { data[key]=ms(start); }
    },
    reused(start,end) {
      data.stt=ms(start,end);
      data.overlap=ms(start,Math.min(end,closed));
    },
    responding(kind) { data.kind=kind; reply=clock(); },
    delivered() {
      if (reply!==undefined && data.host===undefined) data.host=ms(reply);
    },
    requesting() { tts??=clock(); },
    decoded() {
      if (tts===undefined || decoded!==undefined || done) return;
      decoded=clock();
      data.tts=ms(tts,decoded);
    },
    packet() {
      if (decoded===undefined || data.first!==undefined || done) return;
      const now=clock();
      data.output=ms(decoded,now);
      data.first=ms(lastVoice ?? closed,now);
    },
    finish(cancelled=false) {
      if (done) return;
      done=true;
      if (cancelled) data.outcome='cancelled';
      else if (trace.failed) data.outcome='error';
      data.kind??='skipped';
      metrics.record(data);
    }
  };
}

export function callMetrics() {
  const samples=[];
  const early={sent:0,reused:0,extra:0};
  return {
    early,
    record(data) {
      // Never retain a turn, trace, account, transcript or provider response.
      const {kind,outcome,first,pause,decision,floor}=data;
      samples.push({kind,outcome,first:pause===undefined ? undefined : first,decision,floor});
      if (samples.length>100) samples.shift();
    },
    summary() {
      const groups=new Map();
      let floors=0,failed=0,decisions=0,missed=0;
      for (const {kind,outcome,first,decision,floor} of samples) {
        if (floor && floor!=='cancelled') {
          floors++;
          if (!['KEEP','FINISH','YIELD'].includes(floor)) failed++;
        }
        if (decision && decision!=='cancelled') {
          decisions++;
          if (decision!=='ok') missed++;
        }
        const key=outcome ?? kind;
        if (!groups.has(key)) groups.set(key,{kind:key,count:0,times:[]});
        const group=groups.get(key);
        group.count++;
        if (first!==undefined && !outcome) group.times.push(first);
      }
      const rows=[...groups.values()].map(({kind,count,times})=>{
        times.sort((a,b)=>a-b);
        const n=times.length;
        if (!n) return {kind,count};
        const median=Math.round((times[Math.floor((n-1)/2)]+times[Math.floor(n/2)])/2);
        return {kind,count,n,median,p95:times[Math.ceil(n*.95)-1]};
      });
      return {early:{...early},floors,failed,decisions,missed,rows};
    }
  };
}
