import { createHash, randomUUID } from "node:crypto";
import type {
  Identity,
  Item,
  ListItemsQuery,
  ListItemsResponse,
  PostItemRequest,
  PostItemResponse,
} from "@hivelink/protocol";

/**
 * Storage abstraction. The server depends only on this interface so that the
 * in-memory implementation (Phase 1, tests) can be replaced by Firebase
 * (Phase 2+) or PostgreSQL later. All methods are scoped by roomId.
 */
export interface RoomStore {
  roomRevision(roomId: string): Promise<number>;
  postItem(roomId: string, author: Identity, req: PostItemRequest): Promise<PostItemResponse>;
  listItems(roomId: string, query: ListItemsQuery): Promise<ListItemsResponse>;
}

export class RequestIdConflictError extends Error {
  constructor() {
    super("requestId was already used with a different payload");
    this.name = "RequestIdConflictError";
  }
}

interface RoomState {
  revision: number;
  items: Item[];
  /** key: memberId + requestId -> stored item and payload fingerprint */
  requests: Map<string, { item: Item; fingerprint: string }>;
}

function fingerprint(req: PostItemRequest): string {
  return createHash("sha256")
    .update(JSON.stringify([req.kind, req.title ?? null, req.body]))
    .digest("hex");
}

export class InMemoryRoomStore implements RoomStore {
  private readonly rooms = new Map<string, RoomState>();

  private room(roomId: string): RoomState {
    let state = this.rooms.get(roomId);
    if (!state) {
      state = { revision: 0, items: [], requests: new Map() };
      this.rooms.set(roomId, state);
    }
    return state;
  }

  roomRevision(roomId: string): Promise<number> {
    return Promise.resolve(this.room(roomId).revision);
  }

  postItem(roomId: string, author: Identity, req: PostItemRequest): Promise<PostItemResponse> {
    const state = this.room(roomId);
    const key = `${author.memberId}:${req.requestId}`;
    const fp = fingerprint(req);
    const prior = state.requests.get(key);
    if (prior) {
      if (prior.fingerprint !== fp) return Promise.reject(new RequestIdConflictError());
      return Promise.resolve({ item: prior.item, revision: state.revision, duplicate: true });
    }
    state.revision += 1;
    const item: Item = {
      id: randomUUID(),
      revision: state.revision,
      kind: req.kind,
      ...(req.title !== undefined ? { title: req.title } : {}),
      body: req.body,
      author,
      createdAt: new Date().toISOString(),
    };
    state.items.push(item);
    state.requests.set(key, { item, fingerprint: fp });
    return Promise.resolve({ item, revision: state.revision, duplicate: false });
  }

  listItems(roomId: string, query: ListItemsQuery): Promise<ListItemsResponse> {
    const state = this.room(roomId);
    const matching = state.items.filter(
      (i) => i.revision > query.sinceRevision && (!query.kind || i.kind === query.kind),
    );
    const items = matching.slice(0, query.limit);
    return Promise.resolve({
      items,
      revision: state.revision,
      hasMore: matching.length > items.length,
    });
  }
}
