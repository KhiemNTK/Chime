import type { Socket } from "socket.io-client";
import { toast } from "sonner";
import { create } from "zustand";
import { useAuthStore } from "@/stores/useAuthStore";
import type { CallHistoryEvent } from "@/services/voiceCallService";

type Phase = "dialing" | "ringing" | "incoming" | "answering" | "connecting" | "connected";
type Signal =
  | { kind: "description"; description: RTCSessionDescriptionInit }
  | { kind: "candidate"; candidate: RTCIceCandidateInit };

type CallView = {
  name: string;
  phase: Phase;
  muted: boolean;
  remoteStream: MediaStream | null;
};

type Session = {
  id: string;
  socket: Socket;
  incoming: boolean;
  requested: boolean;
  localStream?: MediaStream;
  peer?: RTCPeerConnection;
  timer?: ReturnType<typeof setTimeout>;
  heartbeat?: ReturnType<typeof setInterval>;
  accepted?: boolean;
  reportedConnection?: boolean;
  queue: Promise<void>;
  pendingSignals: Signal[];
  candidates: RTCIceCandidateInit[];
};

type VoiceState = {
  call: CallView | null;
  lastHistoryEvent: CallHistoryEvent | null;
  start: (conversationId: string, name: string) => Promise<void>;
  accept: () => Promise<void>;
  hangUp: () => void;
  toggleMute: () => void;
};

type CallReply<T> = { ok: false; message: string } | ({ ok: true } & T);
type StartedReply = { offline: true } | { offline?: false; ringMs: number; iceServers: RTCIceServer[] };
type AcceptedReply = { iceServers: RTCIceServer[] };
type CallKey = { callId: string };

let socket: Socket | undefined;
let current: Session | undefined;

const isCurrent = (session: Session) => current === session;
const messageFor = (error: unknown) => error instanceof Error ? error.message : "Voice call unavailable.";

async function request<T extends object = object>(
  session: Session,
  event: string,
  data: object = {},
): Promise<T> {
  if (!session.socket.connected) throw new Error("The call connection was lost.");
  const reply: CallReply<T> = await session.socket.timeout(8000)
    .emitWithAck(`voice:${event}`, { ...data, callId: session.id });
  if (!reply.ok) throw new Error(reply.message);
  return reply;
}

const updateView = (patch: Partial<CallView>) => {
  useVoiceCallStore.setState(({ call }) => ({ call: call && { ...call, ...patch } }));
};

const finish = (session: Session, message?: string, notify = false) => {
  if (current !== session) return;
  current = undefined;
  clearTimeout(session.timer);
  clearInterval(session.heartbeat);
  if (session.peer) {
    session.peer.onconnectionstatechange = null;
    session.peer.onicecandidate = null;
    session.peer.ontrack = null;
    session.peer.close();
  }
  session.localStream?.getTracks().forEach((track) => track.stop());
  useVoiceCallStore.setState({ call: null });
  if (message) toast.info(message);
  if (notify && (session.incoming || session.requested)) {
    const event = session.incoming && !session.requested ? "decline" : "end";
    void request(session, event).catch(() => {});
  }
};

const expireAfter = (session: Session, ms: number, message: string) => {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => finish(session, message, true), ms);
};

const createSession = (activeSocket: Socket, id: string, name: string, incoming: boolean) => {
  const session: Session = {
    id,
    socket: activeSocket,
    incoming,
    requested: false,
    queue: Promise.resolve(),
    pendingSignals: [],
    candidates: [],
  };
  current = session;
  useVoiceCallStore.setState({
    call: { name, phase: incoming ? "incoming" : "dialing", muted: false, remoteStream: null },
  });
  return session;
};

const microphoneAvailable = () =>
  typeof navigator.mediaDevices?.getUserMedia === "function"
  && typeof globalThis.RTCPeerConnection === "function";

const prepareMicrophone = async (session: Session) => {
  if (!microphoneAvailable()) throw new Error("Voice calls need microphone access over HTTPS or localhost.");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (current !== session) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }
    session.localStream = stream;
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      throw new Error("Allow microphone access in your browser to use voice calls.");
    }
    throw new Error("Could not open your microphone. Check that it is connected and available.");
  }
};

const loseMedia = (session: Session) => finish(session, "Could not maintain the voice connection.", true);

const reportConnection = (session: Session) => {
  if (session.reportedConnection) return;
  session.reportedConnection = true;
  void request(session, "connected").catch(() => { session.reportedConnection = false; });
};

const applySignal = async (session: Session, signal: Signal) => {
  const peer = session.peer;
  if (!peer || current !== session) return;
  if (signal.kind === "candidate") {
    if (peer.remoteDescription) await peer.addIceCandidate(signal.candidate);
    else if (session.candidates.length < 128) session.candidates.push(signal.candidate);
    return;
  }
  await peer.setRemoteDescription(signal.description);
  for (const candidate of session.candidates) await peer.addIceCandidate(candidate);
  session.candidates = [];
  if (signal.description.type === "offer") {
    await peer.setLocalDescription(await peer.createAnswer());
    await request(session, "signal", {
      signal: { kind: "description", description: peer.localDescription },
    });
  }
};

const enqueueSignal = (session: Session, signal: Signal) => {
  if (!session.peer) {
    if (session.pendingSignals.length < 128) session.pendingSignals.push(signal);
    return;
  }
  session.queue = session.queue.then(() => applySignal(session, signal)).catch(() => loseMedia(session));
};

const createPeer = (session: Session, iceServers: RTCIceServer[]) => {
  const local = session.localStream;
  if (!local) throw new Error("Microphone unavailable.");
  const peer = new RTCPeerConnection({ iceServers });
  session.peer = peer;
  for (const track of local.getTracks()) peer.addTrack(track, local);
  peer.onicecandidate = ({ candidate }) => {
    if (current !== session || !candidate?.candidate) return;
    void request(session, "signal", { signal: { kind: "candidate", candidate: candidate.toJSON() } })
      .catch(() => loseMedia(session));
  };
  peer.ontrack = ({ track, streams }) => {
    if (current === session) updateView({ remoteStream: streams[0] ?? new MediaStream([track]) });
  };
  peer.onconnectionstatechange = () => {
    if (current !== session) return;
    if (peer.connectionState === "connected") {
      clearTimeout(session.timer);
      updateView({ phase: "connected" });
      reportConnection(session);
    } else if (peer.connectionState === "disconnected") {
      updateView({ phase: "connecting" });
      expireAfter(session, 10_000, "The voice connection was interrupted.");
    } else if (peer.connectionState === "failed") {
      loseMedia(session);
    }
  };
  for (const signal of session.pendingSignals) enqueueSignal(session, signal);
  session.pendingSignals = [];
  return peer;
};

const startNegotiation = (session: Session) => {
  updateView({ phase: "connecting" });
  expireAfter(session, 20_000, "Could not connect the voice call.");
  session.heartbeat = setInterval(() => {
    if (session.peer?.connectionState === "connected") reportConnection(session);
    void request(session, "heartbeat").catch(() => loseMedia(session));
  }, 15_000);
};

const sendOffer = async (session: Session) => {
  if (!session.peer) return;
  startNegotiation(session);
  try {
    await session.peer.setLocalDescription(await session.peer.createOffer());
    await request(session, "signal", {
      signal: { kind: "description", description: session.peer.localDescription },
    });
  } catch {
    loseMedia(session);
  }
};

export const useVoiceCallStore = create<VoiceState>(() => ({
  call: null,
  lastHistoryEvent: null,
  start: async (conversationId, name) => {
    if (current) return;
    if (!socket?.connected) {
      toast.error("Connect to Chime before starting a voice call.");
      return;
    }
    if (!microphoneAvailable() || !globalThis.crypto?.randomUUID) {
      toast.error("Voice calls need microphone access over HTTPS or localhost.");
      return;
    }
    const session = createSession(socket, crypto.randomUUID(), name, false);
    try {
      if (!(await prepareMicrophone(session))) return;
      session.requested = true;
      const started = await request<StartedReply>(session, "start", { conversationId });
      if (started.offline) {
        finish(session, "They're offline. A missed call was recorded.");
        return;
      }
      if (!isCurrent(session)) {
        void request(session, "end").catch(() => {});
        return;
      }
      createPeer(session, started.iceServers);
      updateView({ phase: "ringing" });
      session.timer = setTimeout(() => finish(session, "No answer."), started.ringMs);
      if (session.accepted) void sendOffer(session);
    } catch (error) {
      finish(session, messageFor(error), true);
    }
  },
  accept: async () => {
    const session = current;
    if (!session || useVoiceCallStore.getState().call?.phase !== "incoming") return;
    updateView({ phase: "answering" });
    try {
      if (!(await prepareMicrophone(session))) return;
    } catch (error) {
      if (current === session) {
        updateView({ phase: "incoming" });
        toast.error(messageFor(error));
      }
      return;
    }
    try {
      session.requested = true;
      const { iceServers } = await request<AcceptedReply>(session, "accept");
      if (current !== session) {
        void request(session, "end").catch(() => {});
        return;
      }
      createPeer(session, iceServers);
      startNegotiation(session);
    } catch (error) {
      finish(session, messageFor(error), true);
    }
  },
  hangUp: () => {
    if (current) finish(current, undefined, true);
  },
  toggleMute: () => {
    const call = useVoiceCallStore.getState().call;
    if (!current?.localStream || !call) return;
    for (const track of current.localStream.getAudioTracks()) track.enabled = call.muted;
    updateView({ muted: !call.muted });
  },
}));

export const bindVoiceCalls = (activeSocket: Socket) => {
  socket = activeSocket;
  useVoiceCallStore.setState({ lastHistoryEvent: null });
  const findSession = (callId: string) =>
    current?.id === callId && current.socket === activeSocket ? current : undefined;

  activeSocket.on("voice:incoming", ({ callId, callerName, ringMs }: CallKey & {
    callerName: string;
    ringMs: number;
  }) => {
    if (socket !== activeSocket) return;
    if (current) {
      if (useVoiceCallStore.getState().call?.phase !== "dialing") return;
      finish(current, undefined, true);
    }
    const session = createSession(activeSocket, callId, callerName, true);
    session.timer = setTimeout(() => finish(session), ringMs);
  });
  activeSocket.on("voice:accepted", ({ callId }: CallKey) => {
    const session = findSession(callId);
    if (!session || session.incoming || session.accepted) return;
    session.accepted = true;
    if (session.peer) void sendOffer(session);
  });
  activeSocket.on("voice:signal", ({ callId, signal }: CallKey & { signal: Signal }) => {
    const session = findSession(callId);
    if (session) enqueueSignal(session, signal);
  });
  activeSocket.on("voice:claimed", ({ callId }: CallKey) => {
    const session = findSession(callId);
    if (session) finish(session, "Call answered in another tab.");
  });
  activeSocket.on("voice:ended", ({ callId, reason }: CallKey & { reason: string }) => {
    const session = findSession(callId);
    if (!session) return;
    if (reason === "declined") finish(session, session.incoming ? undefined : "Call declined.");
    else if (reason === "unavailable") finish(session, "This call is no longer available.");
    else if (reason === "timeout") finish(session, session.incoming ? undefined : "No answer.");
    else if (reason === "offline") finish(session, "They're offline. A missed call was recorded.");
    else finish(session, reason === "disconnected" ? "The other person disconnected." : "Call ended.");
  });
  activeSocket.on("voice:history", (event: CallHistoryEvent) => {
    if (socket !== activeSocket || useVoiceCallStore.getState().lastHistoryEvent?.id === event.id) return;
    useVoiceCallStore.setState({ lastHistoryEvent: event });
    if (event.outcome === "missed" && event.calleeId === useAuthStore.getState().user?._id && !document.hidden) {
      toast.info("Missed voice call", { description: "Open the chat's call history to call back." });
    }
  });
  activeSocket.on("disconnect", () => {
    if (current?.socket === activeSocket) finish(current, "The call connection was lost.");
  });
};
