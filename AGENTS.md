# Project rules: Love-Verse BACKEND repo

Stack: Node.js, Express, Socket.IO, MongoDB, JWT auth, Agora token generation,
Firebase notifications.
The FRONTEND is a separate repository (React + Vite + Capacitor Android). You
cannot see or edit it from here.

## Golden rule
Existing working features must NEVER break. Fixing one bug or adding one
feature must not change the behavior of anything else. Real users and their
data depend on this server.

## How to work
1. Do exactly ONE task per request. Never mix a bug fix, a new feature and
   refactoring.
2. Change only the lines needed for the task. Do NOT refactor, rename,
   reformat, reorder imports, or "clean up" code I did not ask about.
3. Do not delete or rewrite working routes, handlers, middleware or socket
   listeners unless the task explicitly requires it.
4. Before editing, tell me: (a) which files and functions you will change,
   (b) what else could be affected, (c) your plan. Wait for my OK if the
   change touches more than 2 files, or touches auth, payments, database
   models or socket handlers.
5. Never rewrite a whole file. Use small, targeted edits.
6. Read the code first. Search for every place a route, event, model field or
   function is used before changing it.
7. If something is unclear or risky, ask me. Do not guess.

## Contracts shared with the frontend repo (do not change without my request)
- Socket.IO event names and payload shapes. The frontend (including old
  installed app versions) depends on them. Never rename or remove an event.
  Only add new optional fields. If a breaking change is truly needed, STOP
  and tell me what the frontend must change too, and the safe deploy order.
- REST routes, request and response formats, and status codes.
- Agora rules: channel name watch_voice_<roomId>; camera/voice uids < 1,000,000;
  Android screen-share uids >= 2,000,000.
- Database schemas, field names and stored data formats. No migrations or
  deletions without my approval.
- Environment variable names. Never hardcode keys or secrets. Never print or
  commit them.

## Protected features (must keep working after every change)
- Sign up, login, Google sign-in, JWT session handling
- Partner connection and room membership checks
- Real-time chat and message delivery
- Call signaling and push notifications
- Agora token route (with and without app certificate)
- Watch Together relays: change_video, play_video, pause_video, seek_video,
  start/request/end_cinema_stream, reactions, cinema chat
- Ludo, orders, and every other route or socket feature already in the app
  (add each new feature to this list when it ships)

## Safety rules
- Never weaken authentication, room-membership checks, validation or rate
  limits to make something work.
- Never log tokens, passwords, personal data or message contents.
- Do not add a dependency without asking me and explaining why.
- Do not upgrade existing dependencies unless I ask.
- Keep server.js startable with "node server.js" exactly as before.

## Git
- One new branch per task (fix/<name> or feat/<name>). Never commit directly
  to main. Keep commits small with a clear message.

## After every change
1. Run: npm test
2. If a check fails because of your change, fix it before telling me you are
   done.
3. Add or update a test for the bug or feature you touched.
4. Report:
   - What you changed (file + function)
   - What you did NOT change
   - Which protected features could be affected, and how you checked
   - What I should test manually (and on which environment)
   - Anything you are unsure about
5. Do not claim something is fixed unless you verified it. Say
   "not verified" for anything you could not run.
