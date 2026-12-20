// HOW TO PLAY: Charlie the coach talks you through the game with real balls.
// The match engine serves the balls (kind 'tut'); your returns don't come back as a rally.
// Each result goes to result() and the coach reacts. Voice lines play only BETWEEN balls,
// never over a count-in.

const SUB = {   // subtitles (same words as the voice lines in tools/voice-lines.json)
  intro: 'The ball is invisible, so you play with your ears. Hold your phone tight, like a paddle.',
  sound1: 'Sound check. A ball on your left…', sound2: '…and one on your right.',
  sound3: 'Headphones make it even clearer.',
  beat: 'tok · tok · tok · PING! Swing on the PING. Three balls.',
  sides: 'Low notes = your left. High notes = your right. Forehand on your racket-hand side. Four balls.',
  speed: 'Hit harder → the ball comes back faster. Over 50 km/h the count-in speeds up.',
  spin: 'Rising whirr = topspin. Falling whoosh = backspin. Just hit them back.',
  chance: 'Drums + a big golden chord = SMASH CHANCE. Swing as HARD as you can!',
  incoming: 'A low roar = you got smashed. Crazy fast. Try to get it back!',
  done: "You're ready! Play the bot, or grab your mates.",
};

const LESSONS = [
  { id: 'beat', title: 'SWING ON THE PING', need: 3, ball: () => ({ x: 0, speed: 20 }) },
  { id: 'sides', title: 'LEFT OR RIGHT', need: 4, ball: (i) => ({ x: [-0.8, 0.8, 0.8, -0.8, 0.8, -0.8][i % 6], speed: 22 }) },
  { id: 'speed', title: 'SPEED', need: 3, ball: (i, ok) => ({ x: i % 2 ? -0.7 : 0.7, speed: [40, 60, 80][Math.min(ok, 2)] }) },
  { id: 'spin', title: 'SPIN', need: 2, ball: (i) => ({ x: i % 2 ? -0.7 : 0.7, speed: 28, spin: i % 2 ? -0.8 : 0.8 }) },
  { id: 'chance', title: 'SMASH CHANCE', need: 1, smash: true, ball: () => ({ x: 0.5, speed: 25, sitter: true }) },
  { id: 'incoming', title: 'INCOMING SMASH', need: 1, maxTries: 2, ball: () => ({ x: -0.6, speed: 135, smash: true }) },
];
export const VOICE_IDS = ['intro', 'sound1', 'sound2', 'sound3', 'next', 'done', 'chance_harder',
  'r_perfect', 'r_nice', 'r_good', 'r_smash', 'r_returned', 'r_smashed', 'r_early', 'r_late', 'r_side', 'r_missed',
  ...LESSONS.map((l) => l.id)];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class Tutorial {
  // match: the Match running kind 'tut'; sound: Sound; onDone(): show the finish buttons
  constructor({ match, sound, onDone }) {
    Object.assign(this, { match, sound, onDone });
    this.stopped = false;
    this.lesson = 0;
    this.total = LESSONS.length;
    this.pending = null;
    this.nice = 0;
  }

  stop() { this.stopped = true; this.sound.hush(); this.pending?.({ ok: false, type: 'stop' }); }

  // Coach talks: subtitle on screen, wait for the line to end.
  async say(id, title) {
    if (this.stopped) return;
    if (title) this.match.status(title, SUB[id] || '', '');
    else if (SUB[id]) this.match.status(this.match.statusBig || '', SUB[id], '');
    await this.sound.say(id);
    await wait(250);
  }

  // The match calls this once per ball: { ok, grade, smash, type }
  result(r) { const p = this.pending; this.pending = null; p?.(r); }

  serve(spec) {
    return new Promise((res) => { this.pending = res; this.match.tutServe(spec); });
  }

  async run() {
    await this.sound.loadVoice(VOICE_IDS);
    if (this.stopped) return;
    this.match.render();
    await this.say('intro', 'HOW TO PLAY');
    // 1. sound check: no swing needed
    await this.say('sound1', 'SOUND CHECK');
    this.sound.testBall(-1); await wait(2600);
    await this.say('sound2');
    this.sound.testBall(1); await wait(2600);
    await this.say('sound3');
    for (let i = 0; i < LESSONS.length && !this.stopped; i++) {
      this.lesson = i + 1; this.match.render();
      if (i > 0) await this.say('next');
      await this.runLesson(LESSONS[i]);
    }
    if (this.stopped) return;
    this.lesson = this.total + 1; this.match.render();
    await this.say('done', "✓ YOU'RE READY");
    this.onDone?.();
  }

  async runLesson(L) {
    await this.say(L.id, L.title);
    let ok = 0, tries = 0;
    while (ok < L.need && !this.stopped) {
      this.match.progress = `${ok}/${L.need}`; this.match.render();
      await wait(400);
      const r = await this.serve(L.ball(tries, ok));
      if (this.stopped || r.type === 'stop') return;
      tries++;
      await wait(r.ok ? 500 : 900);   // let the hit / fail sound finish
      if (r.ok) {
        if (L.smash && !r.smash) { await this.say('chance_harder'); continue; }
        ok++;
        await this.sound.say(r.smash ? 'r_smash' : L.id === 'incoming' ? 'r_returned'
          : r.grade === 'perfect' ? 'r_perfect' : (this.nice++ % 2 ? 'r_good' : 'r_nice'));
      } else if (L.id === 'incoming') {
        await this.sound.say('r_smashed');
      } else {
        await this.sound.say({ early: 'r_early', late: 'r_late', side: 'r_side' }[r.type] || 'r_missed');
      }
      if (L.maxTries && tries >= L.maxTries) break;
      if (tries - ok >= 5) break;   // stuck: move on rather than loop forever
    }
    this.match.progress = `${L.need}/${L.need}`; this.match.render();
  }
}
