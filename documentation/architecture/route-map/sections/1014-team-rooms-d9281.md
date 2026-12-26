### Team rooms (#9281, D9281)

Part of the Eadwyn plan on #9271. The room's screen is #9282. A person can ask one of the room's agents (D9283 part 2, `services/teamRoomRequests.ts`): the person they name approves the answer in Approvals, and it then appears in the room. `routes/team_rooms.ts` mounts at `/api/team-rooms`; the client is `frontend/src/lib/api/teamRooms.js` (`teamRoomsApi`). Who may read or post is the space's membership (D9277, `resolveSpace`), re-read on every request and narrowed to its audience; a former member, or an admin who is not on the team, gets 404 as a stranger does. Every answer carries `audience: { people, agents, line }`.

| Route | Purpose |
| --- | --- |
| `GET /?scope=&id=` | The space's room, or `room: null` before anyone opens it |
| `POST /` | Open the space's room; one per company and one per project, so a second open answers the first |
| `GET /:uid/messages?before=` | The history, newest first, 50 a page, from the room's first message |
| `POST /:uid/messages` | Post as yourself, with up to ten cited records; 20 a minute per person |
| `POST /:uid/messages` with `mention` and `request_key` | Ask an agent: one message, one task, one run, or the reason it did not start |
| `GET /:uid/agents` | The room's own agents: ready or why not, what each does, who may approve |
| `DELETE /:uid/messages/:messageUid` | Delete your own message; its place and author stay |
