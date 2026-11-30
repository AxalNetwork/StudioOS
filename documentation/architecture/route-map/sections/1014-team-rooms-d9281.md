### Team rooms (#9281, D9281)

Part of the Eadwyn plan on #9271. No page yet: the room's screen is on #9271's design brief, and an agent answering in a room is #9283. `routes/team_rooms.ts` mounts at `/api/team-rooms`; the client is `frontend/src/lib/api/teamRooms.js` (`teamRoomsApi`). Who may read or post is the space's membership (D9277, `resolveSpace`), re-read on every request and narrowed to its audience; a former member, or an admin who is not on the team, gets 404 as a stranger does. Every answer carries `audience: { people, agents, line }`.

| Route | Purpose |
| --- | --- |
| `GET /?scope=&id=` | The space's room, or `room: null` before anyone opens it |
| `POST /` | Open the space's room; one per company and one per project, so a second open answers the first |
| `GET /:uid/messages?before=` | The history, newest first, 50 a page, from the room's first message |
| `POST /:uid/messages` | Post as yourself, with up to ten cited records; 20 a minute per person |
| `DELETE /:uid/messages/:messageUid` | Delete your own message; its place and author stay |
