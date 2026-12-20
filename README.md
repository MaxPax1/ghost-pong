# Ghost Pong

Ping pong with an invisible ball. Your phone is the paddle.

**Play:** https://maxpax1.github.io/ghost-pong/ (open in Safari on iPhone)

## How it works
- The ball is a **sound**: the hit, a rising whistle, then a steady countdown,
  **TOK · tok · tok · PING**. Swing on the PING. The game learns if you tend to swing
  early or late (including Bluetooth delay) and corrects for it.
- **Left/right:** with earbuds you hear the side. Without them, high notes mean right and low notes mean left.
- **Aim:** lean the phone's **tip** left or right as you hit. The ball goes where you point.
- **Power, topspin (brush up), backspin (chop down)**, smash on very hard swings.

## Modes
- **Training:** endless balls from a coach, no score, track your best streak.
- **vs Bot:** 1v1 to 11.
- **Host / Join, 2 players:** classic 1v1 to 11.
- **Host / Join, 3–6 players:** sit around the table in the order shown (next name on your
  right), point the tip at who you want to send the ball to. 3 lives each, last one standing wins.
- **Swing Lab:** records labelled swings and exports a data file, used to tune the detection.

## Tips
Turn silent mode off, use earbuds, grip tight. Settings → Difficulty: start on Easy.
For the best connection, be on the same Wi-Fi or hotspot.

## Tech
Plain HTML/JS, no build step. Device motion → swing detection and aim (`js/motion.js`), rules and
seating geometry (`js/game.js`), Web Audio (`js/audio.js`), WebRTC via PeerJS in a star layout with
host relay, clock sync and a heartbeat (`js/net.js`). On a computer without motion sensors there's a
keyboard mode (F/R/V forehand flat/top/back, J/U/N backhand, 1/2/3 aim, Shift = smash).
