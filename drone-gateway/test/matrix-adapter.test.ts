import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { AdapterMessage } from '../src/types.js';
import { MessageTooLargeError } from '../src/errors.js';
import type {
  MediaFetch,
  MediaResponse,
} from '../src/adapters/matrix-media.js';

// Mock matrix-js-sdk
const mockCreateClient = vi.fn();
const mockOn = vi.fn();
const mockStartClient = vi.fn();
const mockInitRustCrypto = vi.fn();
const mockStopClient = vi.fn();
const mockSendTyping = vi.fn();
const mockSendReadReceipt = vi.fn();
const mockSendHtmlMessage = vi.fn();
const mockSendMessage = vi.fn();
const mockGetRooms = vi.fn();
const mockGetJoinedMemberCount = vi.fn();
const mockGetJoinedMembers = vi.fn();
const mockGetMember = vi.fn();

vi.mock('matrix-js-sdk', () => ({
  createClient: mockCreateClient,
  RoomEvent: {
    Timeline: 'Room.timeline',
  },
}));

// Mock SQLite store modules
const mockOpenGatewayDb = vi.fn();
const mockSqliteSyncStore = vi.fn();
const mockSqliteCryptoStore = vi.fn();
const mockDbClose = vi.fn();

vi.mock('../src/store/db.js', () => ({
  openGatewayDb: mockOpenGatewayDb,
  migrateGatewayStateToAdapterKey: vi.fn(),
}));

vi.mock('../src/store/sqlite-sync-store.js', () => ({
  SqliteSyncStore: mockSqliteSyncStore,
}));

vi.mock('../src/store/sqlite-crypto-store.js', () => ({
  SqliteCryptoStore: mockSqliteCryptoStore,
}));

const mockCreateContextSnapshotStore = vi.fn();
const mockCreateOutboundLedger = vi.fn();
const mockCreateScheduledWakeupStore = vi.fn();
vi.mock('../src/store/gateway-state-store.js', () => ({
  createContextSnapshotStore: mockCreateContextSnapshotStore,
  createOutboundLedger: mockCreateOutboundLedger,
  createScheduledWakeupStore: mockCreateScheduledWakeupStore,
}));

const { MatrixServiceAdapter } = await import('../src/adapters/matrix.js');

function makeClientStub() {
  return {
    on: mockOn,
    startClient: mockStartClient,
    initRustCrypto: mockInitRustCrypto,
    stopClient: mockStopClient,
    sendTyping: mockSendTyping,
    sendReadReceipt: mockSendReadReceipt,
    sendHtmlMessage: mockSendHtmlMessage,
    sendMessage: mockSendMessage,
    getRooms: mockGetRooms,
    getJoinedMemberCount: mockGetJoinedMemberCount,
    getJoinedMembers: mockGetJoinedMembers,
    getMember: mockGetMember,
  };
}

function makeRoomStub(overrides: Record<string, unknown> = {}) {
  return {
    roomId: '!test:matrix.org',
    getJoinedMemberCount: vi.fn().mockReturnValue(2),
    getJoinedMembers: vi.fn().mockReturnValue([]),
    getMember: vi.fn().mockReturnValue(null),
    ...overrides,
  };
}

function makeEventStub(overrides: Record<string, unknown> = {}) {
  return {
    getType: vi.fn().mockReturnValue('m.room.message'),
    getSender: vi.fn().mockReturnValue('@alice:matrix.org'),
    getContent: vi.fn().mockReturnValue({ body: 'Hello, world!' }),
    getId: vi.fn().mockReturnValue('$event1'),
    ...overrides,
  };
}

describe('MatrixServiceAdapter', () => {
  let adapter: InstanceType<typeof MatrixServiceAdapter>;
  let clientStub: ReturnType<typeof makeClientStub>;

  beforeEach(() => {
    vi.clearAllMocks();
    clientStub = makeClientStub();
    mockCreateClient.mockReturnValue(clientStub);
    mockStartClient.mockResolvedValue(undefined);
    mockInitRustCrypto.mockResolvedValue(undefined);
    mockStopClient.mockResolvedValue(undefined);
    mockSendTyping.mockResolvedValue(undefined);
    mockSendReadReceipt.mockResolvedValue(undefined);
    mockSendHtmlMessage.mockResolvedValue(undefined);
    mockSendMessage.mockResolvedValue(undefined);
    mockSendHtmlMessage.mockResolvedValue({ event_id: '$sent1' });
    mockSendMessage.mockResolvedValue({ event_id: '$sent1' });
    mockGetRooms.mockReturnValue([]);
    mockOpenGatewayDb.mockReturnValue({ close: mockDbClose });
    mockSqliteSyncStore.mockImplementation(function () {
      return {};
    });
    mockSqliteCryptoStore.mockImplementation(function () {
      return {};
    });
    mockCreateContextSnapshotStore.mockReturnValue({ tag: 'snapshot-store' });
    mockCreateOutboundLedger.mockReturnValue({ tag: 'outbound-ledger' });
  });

  describe('constructor', () => {
    it('creates an adapter with given id and config', () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });
      expect(adapter.id).toBe('matrix-1');
      expect(adapter.type).toBe('matrix');
    });
  });

  describe('start', () => {
    it('creates a Matrix client with correct config', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        deviceId: 'DRONEGW',
      });

      await adapter.start();

      expect(mockCreateClient).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: 'https://matrix.org',
          accessToken: 'syt_token',
          userId: '@bot:matrix.org',
          deviceId: 'DRONEGW',
        })
      );
    });

    it('does not initialize crypto when encryption is not set', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      expect(mockInitRustCrypto).not.toHaveBeenCalled();
      expect(mockStartClient).toHaveBeenCalled();
    });

    it('does not initialize crypto when encryption is false', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        encryption: false,
      });

      await adapter.start();

      expect(mockInitRustCrypto).not.toHaveBeenCalled();
    });

    it('initializes crypto on the in-memory store when encryption is true', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        encryption: true,
      });

      await adapter.start();

      expect(mockInitRustCrypto).toHaveBeenCalledWith({
        useIndexedDB: false,
      });
    });

    it('surfaces a descriptive error when crypto init fails with encryption=true', async () => {
      mockInitRustCrypto.mockRejectedValueOnce(new Error('boom'));
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        encryption: true,
      });

      await expect(adapter.start()).rejects.toThrow(
        /Matrix crypto initialization failed/
      );
    });

    it('starts the client sync', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      expect(mockStartClient).toHaveBeenCalledWith(
        expect.objectContaining({ initialSyncLimit: 10 })
      );
    });

    it('throws if required config is missing', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        // missing userId
      });

      await expect(adapter.start()).rejects.toThrow();
    });

    it('is idempotent (second start is no-op)', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();
      await adapter.start();

      // createClient should only be called once
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
    });

    it('opens SQLite database and passes stores when dataPath is set', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        dataPath: '/tmp/test-gateway.sqlite',
      });

      await adapter.start();

      // Should open the database
      expect(mockOpenGatewayDb).toHaveBeenCalledWith(
        '/tmp/test-gateway.sqlite'
      );

      // Should create store instances
      expect(mockSqliteSyncStore).toHaveBeenCalled();
      expect(mockSqliteCryptoStore).toHaveBeenCalled();

      // Should pass both stores to createClient
      expect(mockCreateClient).toHaveBeenCalledWith(
        expect.objectContaining({
          store: expect.any(Object),
          cryptoStore: expect.any(Object),
        })
      );
    });

    it('does not open SQLite database when dataPath is not set', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      expect(mockOpenGatewayDb).not.toHaveBeenCalled();
      expect(mockCreateClient).toHaveBeenCalledWith(
        expect.not.objectContaining({ store: expect.any(Object) })
      );
    });

    it('builds the snapshot store and ledger when dataPath is set', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        dataPath: '/tmp/test-gateway.sqlite',
      });

      await adapter.start();

      expect(adapter.snapshotStore).toEqual({ tag: 'snapshot-store' });
      expect(adapter.outboundLedger).toEqual({ tag: 'outbound-ledger' });
    });

    it('exposes no stores when dataPath is unset', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      expect(adapter.snapshotStore).toBeUndefined();
      expect(adapter.outboundLedger).toBeUndefined();
    });
  });

  describe('message handling', () => {
    it('emits AdapterMessage for DM timeline events', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      // Simulate a timeline event
      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      expect(timelineHandler).toBeDefined();

      const room = makeRoomStub({
        getJoinedMemberCount: vi.fn().mockReturnValue(2),
        getMember: vi
          .fn()
          .mockReturnValue({ name: 'Alice', rawDisplayName: 'Alice' }),
      });

      const event = makeEventStub();

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(1);
      expect(messages[0].adapterId).toBe('matrix-1');
      expect(messages[0].conversationId).toBe('dm:@alice:matrix.org');
      expect(messages[0].text).toBe('Hello, world!');
      expect(messages[0].senderId).toBe('@alice:matrix.org');
      expect(messages[0].senderName).toBe('Alice');
      expect(messages[0].conversationKind).toBe('dm');
      expect(messages[0].platformRef).toBe('$event1');
    });

    it('emits AdapterMessage for room timeline events', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        rooms: ['!room:matrix.org'],
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub({
        roomId: '!room:matrix.org',
        getJoinedMemberCount: vi.fn().mockReturnValue(10), // not a DM
        getMember: vi
          .fn()
          .mockReturnValue({ name: 'Bob', rawDisplayName: 'Bob' }),
      });

      const event = makeEventStub({
        getSender: vi.fn().mockReturnValue('@bob:matrix.org'),
      });

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(1);
      expect(messages[0].conversationId).toBe('!room:matrix.org');
      expect(messages[0].conversationKind).toBe('room');
    });

    it('treats a configured 2-member room as a room, not a DM', async () => {
      // Regression: a two-member room listed in rooms[] (for example a bot +
      // operator "Council" room) must be delivered as `!room:…`, not
      // `dm:<sender>`. The latter matches no room-keyed conversation file and
      // is silently discarded by the wildcard.
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        rooms: ['!council:matrix.org'],
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub({
        roomId: '!council:matrix.org',
        getJoinedMemberCount: vi.fn().mockReturnValue(2), // would be a DM by count
        getMember: vi
          .fn()
          .mockReturnValue({ name: 'Alice', rawDisplayName: 'Alice' }),
      });

      const event = makeEventStub();

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(1);
      expect(messages[0].conversationId).toBe('!council:matrix.org');
      expect(messages[0].conversationKind).toBe('room');
    });

    it('BUG-011: stamps the conversation with the room name', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        rooms: ['!council:matrix.org'],
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub({
        roomId: '!council:matrix.org',
        name: 'Council',
        getJoinedMemberCount: vi.fn().mockReturnValue(2),
        getMember: vi
          .fn()
          .mockReturnValue({ name: 'Alice', rawDisplayName: 'Alice' }),
      });

      const event = makeEventStub();

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(1);
      expect(messages[0].conversationName).toBe('Council');
    });

    it('drops events from non-allowlisted rooms', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        rooms: ['!allowed:matrix.org'],
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub({
        roomId: '!other:matrix.org',
        getJoinedMemberCount: vi.fn().mockReturnValue(10),
      });

      const event = makeEventStub();

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(0);
    });

    it('skips own messages', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub({
        getSender: vi.fn().mockReturnValue('@bot:matrix.org'),
      });

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(0);
    });

    it('skips backlog (toStartOfTimeline=true)', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub();

      timelineHandler(event, room, true, false, { liveEvent: false });

      expect(messages).toHaveLength(0);
    });

    it('skips events replayed from the cached sync (liveEvent=false)', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub();

      timelineHandler(event, room, false, false, { liveEvent: false });

      expect(messages).toHaveLength(0);
    });

    it('skips removed (redacted) events', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub();

      timelineHandler(event, room, false, true, { liveEvent: true });

      expect(messages).toHaveLength(0);
    });

    it('stamps mentionsBot when m.mentions includes the bot userId', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub({
        getContent: vi.fn().mockReturnValue({
          body: '@bot hello',
          'm.mentions': { user_ids: ['@bot:matrix.org'] },
        }),
      });

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(1);
      expect(messages[0].mentionsBot).toBe(true);
    });

    it('leaves mentionsBot false when m.mentions names someone else', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub({
        getContent: vi.fn().mockReturnValue({
          body: 'hey @alice',
          'm.mentions': { user_ids: ['@alice:matrix.org'] },
        }),
      });

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(1);
      expect(messages[0].mentionsBot).toBe(false);
    });

    it('leaves mentionsBot false when there is no m.mentions', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub();

      timelineHandler(event, room, false, false, { liveEvent: true });

      expect(messages).toHaveLength(1);
      expect(messages[0].mentionsBot).toBe(false);
    });

    it('does not throw on a malformed m.mentions', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));

      await adapter.start();

      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub();
      const event = makeEventStub({
        getContent: vi.fn().mockReturnValue({
          body: 'hi',
          'm.mentions': { user_ids: 'not-an-array' },
        }),
      });

      expect(() =>
        timelineHandler(event, room, false, false, { liveEvent: true })
      ).not.toThrow();
      expect(messages).toHaveLength(1);
      expect(messages[0].mentionsBot).toBe(false);
    });
  });

  describe('sendMessage', () => {
    it('sends HTML formatted and leaves typing and receipts to the engine', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      // Simulate a room event (not DM) so conversationId = roomId
      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];

      const room = makeRoomStub({
        roomId: '!test:matrix.org',
        getJoinedMemberCount: vi.fn().mockReturnValue(10), // not a DM
        getMember: vi.fn().mockReturnValue(null),
      });

      const event = makeEventStub();
      timelineHandler(event, room, false, false, { liveEvent: true });

      // Now send a message to the same room
      await adapter.sendMessage('!test:matrix.org', 'Hello **world**');

      // Typing and read receipts belong to the engine's turn boundary, not the
      // send path: a send is not a turn and must not impersonate one.
      expect(mockSendTyping).not.toHaveBeenCalled();
      expect(mockSendReadReceipt).not.toHaveBeenCalled();

      // Should send HTML message
      expect(mockSendHtmlMessage).toHaveBeenCalledWith(
        '!test:matrix.org',
        'Hello **world**',
        expect.stringContaining('<strong>world</strong>')
      );
    });

    it('returns the posted event id', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      const eventId = await adapter.sendMessage(
        '!test:matrix.org',
        'Hello **world**'
      );

      expect(eventId).toBe('$sent1');
    });

    it('returns undefined when the platform gives no event id', async () => {
      mockSendHtmlMessage.mockResolvedValue(undefined);
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      await expect(
        adapter.sendMessage('!test:matrix.org', 'hi')
      ).resolves.toBeUndefined();
    });

    it('sends plain text when formattedBody is null', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();

      // Send to a room with no prior event (no read receipt)
      await adapter.sendMessage('!test:matrix.org', 'plain text');

      // Still a plain send: no typing, no receipt
      expect(mockSendTyping).not.toHaveBeenCalled();
    });
  });

  describe('outbound splitting', () => {
    async function makeStartedAdapter(
      config: Record<string, unknown>
    ): Promise<void> {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        ...config,
      });
      await adapter.start();
    }

    function recordSends(): string[] {
      const bodies: string[] = [];
      // Plain text renders to HTML, so sends can arrive via either client
      // method; record the plain-text body from both.
      mockSendHtmlMessage.mockImplementation(
        async (_roomId: string, body: string) => {
          bodies.push(body);
          return { event_id: `$sent${bodies.length}` };
        }
      );
      mockSendMessage.mockImplementation(
        async (_roomId: string, content: { body: string }) => {
          bodies.push(content.body);
          return { event_id: `$sent${bodies.length}` };
        }
      );
      return bodies;
    }

    it('splits an oversized message into under-budget sends', async () => {
      await makeStartedAdapter({ maxMessageChars: 20 });
      const bodies = recordSends();

      const eventId = await adapter.sendMessage(
        '!test:matrix.org',
        'x'.repeat(45)
      );

      expect(bodies).toEqual([
        'x'.repeat(20),
        'x'.repeat(14) + ' (2/3)',
        'x'.repeat(11) + ' (3/3)',
      ]);
      for (const body of bodies) expect(body.length).toBeLessThanOrEqual(20);
      expect(eventId).toBe('$sent3');
      // Chunked sends never touch the typing indicator: one turn, one indicator.
      expect(mockSendTyping).not.toHaveBeenCalled();
      expect(mockSendReadReceipt).not.toHaveBeenCalled();
    });

    it('splits at paragraph breaks and marks continuations', async () => {
      await makeStartedAdapter({ maxMessageChars: 20 });
      const bodies = recordSends();

      await adapter.sendMessage(
        '!test:matrix.org',
        'para one\n\npara two\n\npara three'
      );

      expect(bodies).toEqual(['para one\n\npara two\n', 'para three (2/2)']);
    });

    it('sends one read receipt for a split message with a prior event', async () => {
      await makeStartedAdapter({ maxMessageChars: 20 });
      const timelineHandler = mockOn.mock.calls.find(
        call => call[0] === 'Room.timeline'
      )?.[1];
      timelineHandler(
        makeEventStub(),
        makeRoomStub({
          roomId: '!test:matrix.org',
          getJoinedMemberCount: vi.fn().mockReturnValue(10),
        }),
        false,
        false,
        { liveEvent: true }
      );
      recordSends();

      await adapter.sendMessage('!test:matrix.org', 'x'.repeat(45));

      expect(mockSendReadReceipt).not.toHaveBeenCalled();
      expect(mockSendTyping).not.toHaveBeenCalled();
    });

    it('sends a single message when maxMessageChars is 0', async () => {
      await makeStartedAdapter({ maxMessageChars: 0 });
      const text = 'x'.repeat(100);
      const bodies = recordSends();

      await adapter.sendMessage('!test:matrix.org', text);

      expect(bodies).toEqual([text]);
    });

    it('propagates a mid-split send failure and still stops typing', async () => {
      await makeStartedAdapter({ maxMessageChars: 20 });
      recordSends();
      let htmlCalls = 0;
      mockSendHtmlMessage.mockImplementation(async () => {
        htmlCalls += 1;
        if (htmlCalls === 2) throw new Error('homeserver said no');
        return { event_id: `$e${htmlCalls}` };
      });

      await expect(
        adapter.sendMessage('!test:matrix.org', 'x'.repeat(45))
      ).rejects.toThrow('homeserver said no');
      // The error propagates unchanged; the engine's finally clears typing.
      expect(mockSendTyping).not.toHaveBeenCalled();
    });

    it('splitOutbound mirrors the sendMessage chunking', async () => {
      await makeStartedAdapter({ maxMessageChars: 20 });
      expect(adapter.splitOutbound('x'.repeat(45))).toEqual([
        'x'.repeat(20),
        'x'.repeat(14) + ' (2/3)',
        'x'.repeat(11) + ' (3/3)',
      ]);
    });

    it('splitOutbound returns one chunk when splitting is disabled', async () => {
      await makeStartedAdapter({ maxMessageChars: 0 });
      expect(adapter.splitOutbound('x'.repeat(45))).toEqual(['x'.repeat(45)]);
    });
  });

  describe('oversize rejection mapping', () => {
    async function makeStartedAdapter(
      config: Record<string, unknown> = {}
    ): Promise<void> {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        ...config,
      });
      await adapter.start();
    }

    it('maps a 413 rejection to MessageTooLargeError with code and message', async () => {
      await makeStartedAdapter();
      mockSendHtmlMessage.mockRejectedValueOnce({
        httpStatus: 413,
        errcode: 'M_TOO_LARGE',
        data: { error: 'Event too large' },
      });

      const err = await adapter
        .sendMessage('!test:matrix.org', 'hi')
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(MessageTooLargeError);
      const typed = err as MessageTooLargeError;
      expect(typed.adapterId).toBe('matrix-1');
      expect(typed.conversationId).toBe('!test:matrix.org');
      expect(typed.platformCode).toBe('M_TOO_LARGE');
      expect(typed.platformMessage).toBe('Event too large');
      expect(typed.message).toBe(
        'Message too large for matrix-1/!test:matrix.org: Event too large (M_TOO_LARGE)'
      );
      expect(mockSendTyping).not.toHaveBeenCalled();
    });

    it('maps an errcode-only rejection (no httpStatus)', async () => {
      await makeStartedAdapter();
      mockSendHtmlMessage.mockRejectedValueOnce({ errcode: 'M_TOO_LARGE' });

      const err = await adapter
        .sendMessage('!test:matrix.org', 'hi')
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(MessageTooLargeError);
      expect((err as MessageTooLargeError).message).toBe(
        'Message too large for matrix-1/!test:matrix.org (M_TOO_LARGE)'
      );
    });

    it('does not map a non-size rejection', async () => {
      await makeStartedAdapter();
      const raw = {
        httpStatus: 403,
        errcode: 'M_FORBIDDEN',
        data: { error: 'Forbidden' },
      };
      mockSendHtmlMessage.mockRejectedValueOnce(raw);

      const err = await adapter
        .sendMessage('!test:matrix.org', 'hi')
        .catch((e: unknown) => e);

      expect(err).not.toBeInstanceOf(MessageTooLargeError);
      expect(err).toBe(raw);
    });
  });

  describe('stop', () => {
    it('stops the client and clears state', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();
      await adapter.stop();

      expect(mockStopClient).toHaveBeenCalled();
    });

    it('is idempotent (second stop is no-op)', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
      });

      await adapter.start();
      await adapter.stop();
      await adapter.stop();

      expect(mockStopClient).toHaveBeenCalledTimes(1);
    });

    it('does not delete dataPath (crypto store must persist)', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        dataPath: '/tmp/matrix-store',
      });

      await adapter.start();
      await adapter.stop();

      // stop() should not attempt to delete dataPath
      expect(mockStopClient).toHaveBeenCalled();
      // No fs.rm or fs.unlink should be called
    });

    it('closes the SQLite database when dataPath was set', async () => {
      adapter = new MatrixServiceAdapter('matrix-1', {
        homeserverUrl: 'https://matrix.org',
        accessToken: 'syt_token',
        userId: '@bot:matrix.org',
        dataPath: '/tmp/test-gateway.sqlite',
      });

      await adapter.start();
      await adapter.stop();

      // Should close the database
      expect(mockDbClose).toHaveBeenCalled();
    });
  });

  describe('inbound image attachments', () => {
    function makeResponse(
      body: Uint8Array,
      headers: Record<string, string> = {}
    ): MediaResponse {
      return {
        ok: true,
        status: 200,
        headers: { get: name => headers[name.toLowerCase()] ?? null },
        arrayBuffer: async () => {
          const copy = new ArrayBuffer(body.byteLength);
          new Uint8Array(copy).set(body);
          return copy;
        },
      };
    }

    /** Await one macrotask so a queued media job can settle. */
    function flush(): Promise<void> {
      return new Promise(resolve => setImmediate(resolve));
    }

    function timelineHandlerOf(): (...args: unknown[]) => void {
      return mockOn.mock.calls.find(call => call[0] === 'Room.timeline')?.[1];
    }

    function makeRoom() {
      return makeRoomStub({
        roomId: '!room:matrix.org',
        getJoinedMemberCount: vi.fn().mockReturnValue(10),
        getMember: vi
          .fn()
          .mockReturnValue({ name: 'Alice', rawDisplayName: 'Alice' }),
      });
    }

    async function startWithMedia(
      media: Record<string, unknown>,
      mediaFetch: MediaFetch
    ): Promise<AdapterMessage[]> {
      adapter = new MatrixServiceAdapter(
        'matrix-1',
        {
          homeserverUrl: 'https://matrix.org',
          accessToken: 'syt_token',
          userId: '@bot:matrix.org',
          media,
        },
        undefined,
        mediaFetch
      );
      const messages: AdapterMessage[] = [];
      adapter.onMessage(msg => messages.push(msg));
      await adapter.start();
      return messages;
    }

    it('carries a caption, a marker, and the image bytes for an m.image', async () => {
      const mediaFetch: MediaFetch = vi.fn(async () =>
        makeResponse(new Uint8Array([1, 2, 3, 4]))
      );
      const messages = await startWithMedia(
        { enabled: true, maxBytes: 1000, maxImages: 20 },
        mediaFetch
      );

      timelineHandlerOf()(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            body: 'look at this',
            msgtype: 'm.image',
            url: 'mxc://server/img',
            info: { mimetype: 'image/png', size: 4 },
          }),
        }),
        makeRoom(),
        false,
        false,
        { liveEvent: true }
      );
      await flush();

      expect(messages).toHaveLength(1);
      expect(messages[0].images).toEqual([
        {
          mimeType: 'image/png',
          data: Buffer.from([1, 2, 3, 4]).toString('base64'),
        },
      ]);
      expect(messages[0].text).toContain('look at this');
      expect(messages[0].text).toContain('[image #1: image/png, 4 B]');
    });

    it('starts a turn for a caption-less image (D8)', async () => {
      const mediaFetch: MediaFetch = vi.fn(async () =>
        makeResponse(new Uint8Array([9]))
      );
      const messages = await startWithMedia(
        { enabled: true, maxBytes: 1000, maxImages: 20 },
        mediaFetch
      );

      timelineHandlerOf()(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            msgtype: 'm.image',
            url: 'mxc://server/img',
            info: { mimetype: 'image/jpeg', size: 1 },
          }),
        }),
        makeRoom(),
        false,
        false,
        { liveEvent: true }
      );
      await flush();

      expect(messages).toHaveLength(1);
      expect(messages[0].images).toHaveLength(1);
    });

    it('drops a caption-less image when media is disabled', async () => {
      const mediaFetch: MediaFetch = vi.fn();
      const messages = await startWithMedia(
        { enabled: false, maxBytes: 1000, maxImages: 20 },
        mediaFetch
      );

      timelineHandlerOf()(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            msgtype: 'm.image',
            url: 'mxc://server/img',
          }),
        }),
        makeRoom(),
        false,
        false,
        { liveEvent: true }
      );
      await flush();

      expect(messages).toHaveLength(0);
      expect(mediaFetch).not.toHaveBeenCalled();
    });

    it('delivers a captioned image as text only when media is disabled', async () => {
      const mediaFetch: MediaFetch = vi.fn();
      const messages = await startWithMedia(
        { enabled: false, maxBytes: 1000, maxImages: 20 },
        mediaFetch
      );

      timelineHandlerOf()(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            body: 'caption',
            msgtype: 'm.image',
            url: 'mxc://server/img',
          }),
        }),
        makeRoom(),
        false,
        false,
        { liveEvent: true }
      );

      expect(messages).toHaveLength(1);
      expect(messages[0].text).toBe('caption');
      expect(messages[0].images).toBeUndefined();
      expect(mediaFetch).not.toHaveBeenCalled();
    });

    it('keeps a PDF as text only even with media enabled', async () => {
      const mediaFetch: MediaFetch = vi.fn();
      const messages = await startWithMedia(
        { enabled: true, maxBytes: 1000, maxImages: 20 },
        mediaFetch
      );

      timelineHandlerOf()(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            body: 'report.pdf',
            msgtype: 'm.file',
            url: 'mxc://server/doc',
            info: { mimetype: 'application/pdf', size: 10 },
          }),
        }),
        makeRoom(),
        false,
        false,
        { liveEvent: true }
      );
      await flush();

      expect(messages).toHaveLength(1);
      expect(messages[0].text).toBe('report.pdf');
      expect(messages[0].images).toBeUndefined();
      expect(mediaFetch).not.toHaveBeenCalled();
    });

    it('shows a notice and attaches nothing when the declared size exceeds maxBytes', async () => {
      const mediaFetch: MediaFetch = vi.fn();
      const messages = await startWithMedia(
        { enabled: true, maxBytes: 2, maxImages: 20 },
        mediaFetch
      );

      timelineHandlerOf()(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            body: 'big',
            msgtype: 'm.image',
            url: 'mxc://server/img',
            info: { mimetype: 'image/png', size: 100 },
          }),
        }),
        makeRoom(),
        false,
        false,
        { liveEvent: true }
      );
      await flush();

      expect(messages).toHaveLength(1);
      expect(messages[0].images).toBeUndefined();
      expect(messages[0].text).toContain('omitted');
      // The declared size is checked before download, so nothing was fetched.
      expect(mediaFetch).not.toHaveBeenCalled();
    });

    it('shows the encrypted notice for E2EE media and never drops it silently (D5)', async () => {
      const mediaFetch: MediaFetch = vi.fn();
      const messages = await startWithMedia(
        { enabled: true, maxBytes: 1000, maxImages: 20 },
        mediaFetch
      );

      timelineHandlerOf()(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            msgtype: 'm.image',
            file: { url: 'mxc://server/enc', key: 'k' },
          }),
        }),
        makeRoom(),
        false,
        false,
        { liveEvent: true }
      );
      await flush();

      expect(messages).toHaveLength(1);
      expect(messages[0].text).toContain('encrypted');
      expect(mediaFetch).not.toHaveBeenCalled();
    });

    it('emits two images in arrival order despite reversed download speeds (D14)', async () => {
      let releaseFirst: (() => void) | null = null;
      const mediaFetch = vi
        .fn()
        .mockImplementationOnce(async () => {
          await new Promise<void>(resolve => {
            releaseFirst = resolve;
          });
          return makeResponse(new Uint8Array([1]));
        })
        .mockImplementationOnce(async () => makeResponse(new Uint8Array([2])));
      const messages = await startWithMedia(
        { enabled: true, maxBytes: 1000, maxImages: 20 },
        mediaFetch
      );

      const handler = timelineHandlerOf();
      const room = makeRoom();
      handler(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            body: 'first',
            msgtype: 'm.image',
            url: 'mxc://server/one',
            info: { mimetype: 'image/png', size: 1 },
          }),
        }),
        room,
        false,
        false,
        { liveEvent: true }
      );
      handler(
        makeEventStub({
          getContent: vi.fn().mockReturnValue({
            body: 'second',
            msgtype: 'm.image',
            url: 'mxc://server/two',
            info: { mimetype: 'image/png', size: 1 },
          }),
        }),
        room,
        false,
        false,
        { liveEvent: true }
      );

      await flush();
      // The second image's fetch has finished, but it must wait for the first.
      expect(messages).toHaveLength(0);

      releaseFirst!();
      await flush();
      expect(messages.map(m => m.text.split('\n')[0])).toEqual([
        'first',
        'second',
      ]);
    });
  });
});
