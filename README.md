# NEON YARD

A neon arena FPS you play in the browser. The Node server handles hit detection, and you can play together on the same server.

## How to run

```bash
npm install
npm start          # http://localhost:3000
```

- Have friends open `http://<server-IP>:3000`
- Options: `PORT=8080 npm start` (change the port), `BOTS=0 npm start` (no bots; default fills the match to 5 players)

## Controls

| Key | Action |
|---|---|
| WASD | Move |
| Space | Jump (stairs climb automatically) |
| Shift | Dash (2.6s cooldown) |
| Left click / right click | Fire / aim (zoom) |
| R | Reload |
| Tab | Scoreboard |

## Rules
- Free-for-all deathmatch. Body shot 24, headshot 62 damage; HP regenerates when you take no damage for 4.5s
- Respawn 3s after death, at the spawn point farthest from enemies
- Jump pads (yellow rings) launch you onto high ground

## Structure
```
server.js          HTTP static files + WebSocket game server (30 tick)
shared/map.js      Map (shared by server and client)
shared/physics.js  Movement, collision, raycasts (shared by server and client)
public/            Client (Three.js + bloom, HUD, Web Audio sound effects)
```

How the netcode works: the client predicts its own movement → the server checks speed and collision. Fire requests are rewound up to 1 second on the server (lag compensation) and then judged. Other players are drawn with ~117ms of interpolation.
