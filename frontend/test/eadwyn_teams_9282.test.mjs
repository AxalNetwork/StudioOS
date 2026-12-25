/**
 * D9282 (#9282) — the Eadwyn panel's Teams tab and a team room (D9274 TEAM1 to TEAM3, the people part of TEAM2).
 *
 *   1. the rooms listed per space: the project's, then its company's; never another company's
 *   2. each room keeps its being open and its draft under its own space
 *   3. a room read: 404 leaves the list, any other failure is "could not be read", never empty
 *   4. the list draws "Only you" first, then the rooms, with each state said
 *   5. a room draws people and agents apart, names a former member, and says a paused agent's reason
 *   6. the audience sits beside Send; a 404 says the room is not available; a failed history is never empty
 *   7. the strips: Teams · Tasks · My tickets beside the chat, Chat first where the chat is a tab
 *   8. the chat's wiring: a room replaces the chat column, the chat's own draft is never the room's
 *
 * Sending, a refused post, a former member's 404 and the phone at 390 px with the keyboard open are in the
 * browser spec `frontend/tests/e2e/teams_9282.spec.js`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { codeOnly } from './_codeOnly.mjs';
import {
  aloneOnTeam, audienceBesideSend, authorView, currentSpaceKey, draftAfterPost, emptyTeamSentence, initials, messageTime, openRoomOf,
  roomListState, roomRead, roomRowLine, roomTitle, teamSpaces, threadOrder, agentStatusLine,
} from '../src/components/advisor/teamsModel.js';
import { PANEL_TABS, PHONE_PANEL_TABS, TeamRoomsList, deskTab } from '../src/components/advisor/EadwynPanels.jsx';
import { RoomRoster, TeamRoomView } from '../src/components/advisor/TeamRoom.jsx';
import { studioTabOf, searchWithTab } from '../src/pages/founder/studioPhoneModel.js';

const ADVISOR = codeOnly(readFileSync('frontend/src/components/advisor/PersonalAdvisor.jsx', 'utf8'));
const inRouter = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const textOf = (markup) => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

const ATLAS = { id: 41, name: 'Synthetic Atlas', company: { uid: 'co-a', name: 'Synthetic Labs' } };
const LABS = { id: 901, uid: 'co-a', company_name: 'Synthetic Labs' };
const OTHER = { id: 902, uid: 'co-b', company_name: 'Synthetic Other' };
const AUD = { people: 3, agents: 1, line: '3 people, 1 agent' };

test('1. the rooms listed are the open project\'s, then its company\'s; a standalone or another company\'s project lists its own only', () => {
  assert.deepEqual(teamSpaces(ATLAS, LABS).map((s) => s.key), ['project:41', 'company:901']);
  assert.deepEqual(teamSpaces(ATLAS, LABS)[0], { key: 'project:41', scope: 'project', id: 41, name: 'Synthetic Atlas' });
  assert.deepEqual(teamSpaces(ATLAS, LABS)[1], { key: 'company:901', scope: 'company', id: 901, name: 'Synthetic Labs', uid: 'co-a' });
  assert.deepEqual(teamSpaces(ATLAS, OTHER).map((s) => s.key), ['project:41'], 'another company\'s room is never listed under this project');
  assert.deepEqual(teamSpaces({ id: 42, name: 'Solo', company: null }, LABS).map((s) => s.key), ['project:42'], 'a standalone project has no company room');
  assert.deepEqual(teamSpaces(null, LABS).map((s) => s.key), ['company:901']);
  assert.deepEqual(teamSpaces(null, null), []);
  assert.deepEqual(teamSpaces({ id: 'x' }, { id: 0 }), [], 'ids that are not positive integers name no space');
  assert.equal(currentSpaceKey(ATLAS, LABS), 'project:41');
  assert.equal(currentSpaceKey(null, LABS), 'company:901');
  assert.equal(currentSpaceKey(null, null), null);
});

test('2. a room opened is kept under the space the chat is in, and comes back after a switch', () => {
  const atlas = teamSpaces(ATLAS, LABS);
  const other = teamSpaces({ id: 43, name: 'Beta', company: { uid: 'co-a' } }, LABS);
  const open = { 'project:41': 'company:901', 'project:43': 'project:43' };
  assert.equal(openRoomOf(open, 'project:41', atlas), 'company:901', 'Atlas left on its company room');
  assert.equal(openRoomOf(open, 'project:43', other), 'project:43', 'Beta left on its own room');
  assert.equal(openRoomOf(open, 'project:41', atlas), 'company:901', 'back on Atlas: the same room');
  assert.equal(openRoomOf(open, 'company:901', teamSpaces(null, LABS)), null, 'nothing was opened from the company alone');
  assert.equal(openRoomOf({ 'project:41': 'company:902' }, 'project:41', atlas), null, 'a room no longer listed is not opened');
  assert.equal(openRoomOf({}, null, []), null);
  // Drafts are kept per room by the chat (roomDrafts[room key]); the chat's own `input` is never a room's.
  assert.match(ADVISOR, /const \[roomDrafts, setRoomDrafts\] = useState\(\{\}\);/);
  assert.match(ADVISOR, /draft=\{roomDrafts\[openRoomSpace\.key\] \|\| ''\}/);
  // onDraft takes a string (typing) or an updater (a post that landed), both against that room's own key.
  assert.match(ADVISOR, /onDraft=\{\(next\) => setRoomDrafts\(\(d\) => \(\{ \.\.\.d, \[openRoomSpace\.key\]: typeof next === 'function' \? next\(d\[openRoomSpace\.key\] \|\| ''\) : next \}\)\)\}/);
  assert.doesNotMatch(ADVISOR.slice(ADVISOR.indexOf('const roomNode ='), ADVISOR.indexOf('const backToChat =')), /setInput/, 'a room never writes the chat\'s draft');
});

test('3. a room read is ok, gone (404) or unreadable; the list never reads an unreadable space as empty', () => {
  const ok = roomRead({ status: 'fulfilled', value: { room: { uid: 'r1', name: 'Everyone in Synthetic Atlas' }, audience: AUD } });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.room.uid, 'r1');
  assert.deepEqual(roomRead({ status: 'rejected', reason: Object.assign(new Error('x'), { status: 404 }) }), { state: 'gone' });
  assert.equal(roomRead({ status: 'rejected', reason: Object.assign(new Error('Server error'), { status: 500 }) }).state, 'unreadable');
  assert.equal(roomRead({ status: 'rejected', reason: new TypeError('Failed to fetch') }).state, 'unreadable');

  const spaces = teamSpaces(ATLAS, LABS);
  assert.deepEqual(roomListState([], {}), { state: 'nospace' });
  assert.deepEqual(roomListState(spaces, null), { state: 'loading' });
  assert.deepEqual(roomListState(spaces, { 'project:41': ok }), { state: 'loading' }, 'one read still out');
  const unread = roomListState(spaces, { 'project:41': ok, 'company:901': { state: 'unreadable' } });
  assert.deepEqual(unread, { state: 'unreadable' }, 'one unreadable space: the list is not drawn as if complete');
  const oneGone = roomListState(spaces, { 'project:41': ok, 'company:901': { state: 'gone' } });
  assert.equal(oneGone.state, 'rooms');
  assert.deepEqual(oneGone.rooms.map((r) => r.space.key), ['project:41'], 'a 404 room leaves the list');
  assert.equal(roomListState(spaces, { 'project:41': { state: 'gone' }, 'company:901': { state: 'gone' } }).state, 'none');
  const both = roomListState(spaces, { 'project:41': ok, 'company:901': { state: 'ok', room: null, audience: AUD } });
  assert.deepEqual(both.rooms.map((r) => r.space.key), ['project:41', 'company:901'], 'the project first, then its company');
});

test('4. the list: the rooms with their audience, each state said, and the empty team named with a link to Team', () => {
  const spaces = teamSpaces(ATLAS, LABS);
  const rooms = roomListState(spaces, {
    'project:41': { state: 'ok', room: { uid: 'r1', name: 'Everyone in Synthetic Atlas' }, audience: AUD },
    'company:901': { state: 'ok', room: null, audience: { people: 5, agents: 1, line: '5 people, 1 agent' } },
  });
  const list = inRouter(h(TeamRoomsList, { list: rooms, openRoom: 'company:901', onOpenRoom() {} }));
  const t = textOf(list);
  assert.match(t, /Everyone in Synthetic Atlas 3 people, 1 agent · project/);
  assert.match(t, /Everyone in Synthetic Labs 5 people, 1 agent · company · no messages yet/);
  assert.ok(t.indexOf('Synthetic Atlas') < t.indexOf('Synthetic Labs'));
  assert.match(list, /aria-current="true"[^>]*data-testid="teams-room-company:901"/, 'the open room is marked');
  assert.doesNotMatch(list, /aria-current="true"[^>]*data-testid="teams-room-project:41"/);

  const unreadable = textOf(inRouter(h(TeamRoomsList, { list: { state: 'unreadable' }, onRetry() {} })));
  assert.match(unreadable, /Team rooms could not be read\. This is not a sign that your teams have none\./);
  assert.match(unreadable, /Retry/);
  assert.doesNotMatch(unreadable, /No team room|not on the team/, 'never drawn as empty');

  const loading = inRouter(h(TeamRoomsList, { list: { state: 'loading' } }));
  assert.match(loading, /role="status">Loading team rooms/);
  assert.doesNotMatch(textOf(loading), /could not be read|No team room/);

  const alone = roomListState([spaces[0]], { 'project:41': { state: 'ok', room: null, audience: { people: 1, agents: 0, line: '1 person, 0 agents' } } });
  const empty = inRouter(h(TeamRoomsList, { list: alone }));
  assert.match(textOf(empty), /No team room yet for Synthetic Atlas You are the only person on Synthetic Atlas’s team, and it has no agent\. Add people or an agent in Team, and the room opens for everyone on it\. Open Team ›/);
  // D9283 part 3: the space's own Team page. `/team` is Axal's public team page.
  assert.match(empty, /href="\/(projects\/\d+|account\/companies\/[\w-]+)\/settings\/team"/);
  assert.match(textOf(inRouter(h(TeamRoomsList, { list: { state: 'nospace' } }))), /Open a company or a project in the switcher/);
  assert.match(textOf(inRouter(h(TeamRoomsList, { list: { state: 'none' } }))), /not on the team of the company or project open now/);
});

test('5. a room draws people and agents apart, names a former member, and an agent that is paused says why', () => {
  assert.deepEqual(authorView({ author: { kind: 'human', name: 'Synthetic Maya Ruiz', on_team: true } }),
    { kind: 'person', name: 'Synthetic Maya Ruiz', mark: 'SR', gone: false, note: null });
  assert.deepEqual(authorView({ author: { kind: 'human', name: 'Synthetic Omar', on_team: false, note: 'no longer on this team' } }),
    { kind: 'person', name: 'Synthetic Omar', mark: 'SO', gone: true, note: 'no longer on this team' });
  assert.equal(authorView({ author: { kind: 'human', name: null, on_team: false } }).name, 'Former member');
  assert.equal(authorView({ author: { kind: 'agent', name: 'Research agent', on_team: true } }).kind, 'agent');
  assert.equal(authorView({ author: { kind: 'system', name: null } }).name, 'Axal');
  assert.equal(initials('  '), '?');

  const now = new Date(2026, 11, 5, 15, 0);
  const at = (h1, m) => { const d = new Date(2026, 11, 5, h1, m); return d.toISOString().replace('T', ' ').slice(0, 19); };
  const messages = [
    { uid: 'm1', author: { kind: 'human', name: 'Synthetic Maya Ruiz', on_team: true }, body: 'First note', created_at: at(14, 31), mine: true, deleted: false },
    { uid: 'm2', author: { kind: 'agent', name: 'Research agent', on_team: true }, body: 'A finding', created_at: at(14, 40), mine: false, deleted: false },
    { uid: 'm3', author: { kind: 'human', name: 'Synthetic Omar', on_team: false, note: 'no longer on this team' }, body: 'Old line', created_at: at(14, 41), mine: false, deleted: false },
    { uid: 'm4', author: { kind: 'human', name: 'Synthetic Noah', on_team: true }, body: null, created_at: at(14, 42), mine: false, deleted: true },
  ];
  const space = teamSpaces(ATLAS, LABS)[0];
  const read = { state: 'ok', room: { uid: 'r1', name: 'Everyone in Synthetic Atlas' }, audience: AUD };
  const agents = { state: 'ok', list: [
    { uid: 'a1', status: 'active', persona: { name: 'Research agent' } },
    { uid: 'a2', status: 'paused', paused_reason: 'cap', resumes_at: '2026-12-31', persona: { name: 'Ledger agent' } },
  ] };
  const room = inRouter(h(TeamRoomView, { space, read, messages, now, agents, onDelete() {} }));
  const kinds = [...room.matchAll(/data-testid="room-message" data-author="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(kinds, ['person', 'agent', 'person', 'person']);
  assert.equal((room.match(/data-mark="agent"/g) || []).length, 3, 'one agent message and two agents in the roster');
  assert.match(room, /data-mark="person">SR</);
  assert.equal((room.match(/>AI agent</g) || []).length, 3, 'every agent carries the tag');
  const t = textOf(room);
  assert.match(t, /Synthetic Omar no longer on this team 14:41 Old line/);
  assert.match(t, /Synthetic Noah 14:42 Message deleted/);
  assert.equal((room.match(/aria-label="Delete your message"/g) || []).length, 1, 'only your own message can be deleted');
  assert.match(t, /Who reads this · 3 people, 1 agent/);
  assert.match(t, /Research agent AI agent Active/);
  assert.match(t, /Ledger agent AI agent Paused · Reached its monthly cap\. Resumes 31 Dec\./);
  assert.match(room, /data-testid="room-agent" data-status="paused"/);
  assert.equal(agentStatusLine({ status: 'paused' }, null), 'Paused · Paused');

  const unreadAgents = textOf(inRouter(h(RoomRoster, { audience: AUD, agents: { state: 'unreadable' } })));
  assert.match(unreadAgents, /agents could not be read, so whether one is paused is not shown/);
  assert.doesNotMatch(textOf(inRouter(h(RoomRoster, { audience: { ...AUD, agents: 0 }, agents: { state: 'unreadable' } }))), /could not be read/);

  assert.deepEqual(threadOrder([[{ uid: 'c' }, { uid: 'b' }], [{ uid: 'b' }, { uid: 'a' }]]).map((m) => m.uid), ['a', 'b', 'c'], 'oldest first, no message twice');
  assert.equal(messageTime(new Date(2026, 11, 3, 9, 5), now), '3 Dec 09:05');
  assert.equal(messageTime(new Date('nope'), now), null);
});

test('6. the audience sits beside Send; a 404 says the room is not available; a failed history is never an empty room', () => {
  const space = teamSpaces(ATLAS, LABS)[0];
  const ok = inRouter(h(TeamRoomView, { space, read: { state: 'ok', room: { uid: 'r1' }, audience: AUD }, messages: [], draft: 'Half a thought' }));
  assert.match(ok, /data-testid="room-audience">Synthetic Atlas team · 3 people, 1 agent</);
  assert.match(ok, /<label for="[^"]+" class="sr-only">Message Everyone in Synthetic Atlas<\/label>/);
  assert.match(ok, />Half a thought<\/textarea>/, 'the draft handed in is in the box');
  assert.match(textOf(ok), /No messages yet 3 people, 1 agent are on Synthetic Atlas’s team\. Nobody has written here yet\. Open Team ›/);
  assert.equal(audienceBesideSend({ scope: 'company', name: null }, null), 'This company’s team');
  assert.equal(roomRowLine(null, 'company'), 'company');
  assert.equal(roomTitle({ scope: 'project', name: null }, null), 'Everyone in this project');
  assert.equal(aloneOnTeam({ people: 1, agents: 0 }), true);
  assert.equal(aloneOnTeam({ people: 1, agents: 1 }), false);
  assert.match(emptyTeamSentence({ name: 'X' }, { people: 2, agents: 0, line: '2 people, 0 agents' }), /^2 people, 0 agents are on X’s team\./);

  const gone = textOf(inRouter(h(TeamRoomView, { space, read: { state: 'gone' }, onBack() {}, backLabel: 'Back to Teams' })));
  assert.match(gone, /Back to Teams This room is not available to you You are not on Synthetic Atlas’s team now\. Your own Eadwyn chat and interview are unchanged\./);
  assert.doesNotMatch(gone, /Send/, 'nothing to write into');

  const failed = inRouter(h(TeamRoomView, { space, read: { state: 'unreadable' }, onRetry() {} }));
  assert.match(textOf(failed), /This room’s messages could not be read\. Nothing is shown rather than an empty room\./);
  assert.doesNotMatch(failed, /data-testid="room-empty"|No messages yet/);
  assert.match(failed, /<textarea[^>]*disabled=""/, 'no post into a room that could not be read');

  const loading = inRouter(h(TeamRoomView, { space, read: { state: 'loading' } }));
  assert.match(loading, /data-testid="room-skeleton"/);
  assert.doesNotMatch(textOf(loading), /No messages yet|could not be read/);
});

test('7. Teams · Tasks · My tickets beside the chat; Chat first where the chat is a tab; ?tab=teams in the URL', () => {
  assert.deepEqual(PANEL_TABS.map((t) => [t.id, t.label]), [['teams', 'Teams'], ['tasks', 'Tasks'], ['tickets', 'My tickets']]);
  assert.deepEqual(PHONE_PANEL_TABS.map((t) => [t.id, t.label]), [['conversation', 'Chat'], ['teams', 'Teams'], ['tasks', 'Tasks'], ['tickets', 'My tickets']]);
  assert.equal(deskTab('conversation'), 'teams', 'the chat\'s own tab reads as Teams beside the chat');
  assert.equal(deskTab('teams'), 'teams');
  assert.equal(deskTab('tasks'), 'tasks');
  assert.equal(deskTab('tickets'), 'tickets');
  assert.equal(deskTab(undefined), 'teams');
  assert.equal(studioTabOf('?tab=teams'), 'teams');
  assert.equal(searchWithTab('?project_id=7', 'teams'), '?project_id=7&tab=teams');
  assert.equal(searchWithTab('?tab=teams&project_id=7', 'conversation'), '?project_id=7', 'Chat removes ?tab=');
});

test('8. the chat\'s wiring: a room takes the chat column, Teams leads the rail, and Chat returns to the chat', () => {
  assert.match(ADVISOR, /const roomSpaces = useMemo\(\(\) => teamSpaces\(activeProjectNow, activeCompanyNow\), \[activeProjectNow, activeCompanyNow\]\);/);
  assert.match(ADVISOR, /const openRoomKey = openRoomOf\(openRooms, chatSpaceKey, roomSpaces\);/);
  // Desktop card: the room in the chat column, Teams in the rail.
  assert.match(ADVISOR, /\{isDesktop && openRoomSpace \? roomNode\('Back to your chat'\) : \(<>\n\s+<Transcript/);
  assert.match(ADVISOR, /\{railTab === 'teams' \? teamsNode\(\{ interview: \(/);
  // Phone and the card below 1024px: Teams is a tab; a room opens in it with "Back to Teams".
  const phone = ADVISOR.slice(ADVISOR.indexOf('if (phone) {'), ADVISOR.indexOf('const containerClass ='));
  assert.match(phone, /panelTab === 'teams' \? \(\n\s+openRoomSpace \? roomNode\('Back to Teams', true\)/);
  assert.match(phone, /teamsNode\(\{ variant: 'phone', chatShown: false, onOpenChat: backToChat, interview: \(/, 'the interview queue under Teams on the phone too');
  assert.match(ADVISOR, /const backToChat = \(\) => \{ closeRoom\(\); setPanelTab\('conversation'\); \};/);
  // Fullscreen: the same room and list.
  assert.match(ADVISOR, /room=\{roomNode\('Back to your chat'\)\}/);
  assert.match(ADVISOR, /\{room \|\| \(<>\n\s+<Transcript/);
  // The interview queue stays reachable from Teams.
  assert.ok((ADVISOR.match(/teamsNode\(\{ interview: \(/g) || []).length >= 2, 'the interview queue under Teams in the card and fullscreen');
});

test('#9911 review 1: a post that lands after the room closed still clears that room\'s draft, and only the sent text', () => {
  assert.equal(draftAfterPost('Ship it', 'Ship it'), '', 'the box still holds what was sent: cleared');
  assert.equal(draftAfterPost('Ship it and more', 'Ship it'), 'Ship it and more', 'typed while sending: kept');
  assert.equal(draftAfterPost('', 'Ship it'), '', 'already empty stays empty');
  assert.equal(draftAfterPost(undefined, 'Ship it'), '');
  assert.equal(draftAfterPost('  Ship it ', '  Ship it '), '', 'compared as sent, untrimmed');
  // TeamRoom clears through the updater before it checks whether it is still mounted.
  const room = codeOnly(readFileSync('frontend/src/components/advisor/TeamRoom.jsx', 'utf8'));
  const send = room.slice(room.indexOf('const onSend = useCallback'), room.indexOf('const onOlder = useCallback'));
  const clear = send.indexOf('onDraft?.((cur) => draftAfterPost(cur, sent));');
  assert.ok(clear > send.indexOf('await teamRoomsApi.post('), 'cleared only after the post landed');
  assert.ok(clear < send.indexOf('if (!alive.current) return;'), 'cleared before the unmount check');
  assert.doesNotMatch(send, /onDraft\?\.\(''\)/, 'no unconditional clear');
});
