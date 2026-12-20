# Ghost Pong

Ping pong with an invisible ball. Your phone is the paddle.

**Play:** https://maxpax1.github.io/ghost-pong/ (open in Safari on iPhone)

## How it works
- The ball is a **sound**. You hear your opponent hit it, it flies toward you in 3D (earbuds recommended) and bounces on your side. Then you swing.
- **Forehand / backhand** depends on which side the ball comes to.
- **Power:** a harder swing sends a faster ball. A hard swing with perfect timing is a smash.
- **Placement:** an early hit pulls the ball cross-court, a late hit pushes it the other way.
- **Topspin:** brush up. The ball arrives early; the receiver must close the face (tilt forward).
- **Backspin:** chop down. The ball arrives late; the receiver must open the face (tilt back).
- **Sidespin** (experimental): twist the wrist. The ball curves late.
- First to 11, win by 2, serve switches every 2 points.

## Playing
1. Both players open the link, tap **Tap to start**, and allow motion access.
2. **Calibrate swing:** 3 forehands + 3 backhands (once per phone).
3. One player taps **Host a game** and reads out the 4-letter code; the other taps **Join a game**.
4. Or play **Practice vs bot** alone.

Tips: turn silent mode off, use earbuds (set *Audio delay → Earbuds* in Settings), grip tight.
For the best connection, be on the same Wi-Fi or hotspot.

## Tech
Plain HTML/JS, no build step. Device motion → swing detection (`js/motion.js`), rules
(`js/game.js`), Web Audio HRTF sound (`js/audio.js`), WebRTC via PeerJS with clock sync
(`js/net.js`). On a computer without motion sensors there's a keyboard mode
(F/R/V forehand flat/top/back, J/U/N backhand, Shift = smash).
