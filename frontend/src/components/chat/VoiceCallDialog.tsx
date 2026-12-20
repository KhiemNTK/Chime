import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useVoiceCallStore } from "@/stores/useVoiceCallStore";

const descriptions = {
  dialing: "Preparing your microphone…",
  ringing: "Waiting for an answer…",
  incoming: "Incoming voice call",
  answering: "Preparing to answer…",
  connecting: "Connecting audio…",
  connected: "Voice call connected",
};

function RemoteAudio({ stream }: { stream: MediaStream }) {
  const player = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    const audio = player.current;
    if (!audio) return;
    let mounted = true;
    audio.srcObject = stream;
    void audio.play().then(
      () => { if (mounted) setBlocked(false); },
      () => { if (mounted) setBlocked(true); },
    );
    return () => {
      mounted = false;
      audio.srcObject = null;
    };
  }, [stream]);

  return (
    <>
      <audio ref={player} autoPlay />
      {blocked && (
        <Button variant="outline" onClick={() => {
          void player.current?.play().then(() => setBlocked(false), () => {});
        }}>
          Play call audio
        </Button>
      )}
    </>
  );
}

export default function VoiceCallDialog() {
  const { call, accept, hangUp, toggleMute } = useVoiceCallStore();
  if (!call) return null;
  const canMute = call.phase === "connecting" || call.phase === "connected";
  const answering = call.phase === "incoming" || call.phase === "answering";

  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-sm"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="break-words">{call.name}</DialogTitle>
          <DialogDescription aria-live="polite">{descriptions[call.phase]}</DialogDescription>
        </DialogHeader>
        {call.remoteStream && <RemoteAudio stream={call.remoteStream} />}
        <DialogFooter>
          {answering && (
            <Button onClick={() => void accept()} disabled={call.phase === "answering"}>
              <Phone aria-hidden="true" /> Accept
            </Button>
          )}
          {canMute && (
            <Button variant="outline" onClick={toggleMute}>
              {call.muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
              {call.muted ? "Unmute mic" : "Mute mic"}
            </Button>
          )}
          <Button variant="destructive" onClick={hangUp}>
            <PhoneOff aria-hidden="true" /> {answering && call.phase === "incoming" ? "Decline" : "End call"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
