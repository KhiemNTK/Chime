import { useEffect, useRef } from "react";
import { queueMessageReceipt } from "@/lib/messageReceipts";
import { useAuthStore } from "@/stores/useAuthStore";
import type { Message } from "@/types/chat";

export const useMessageRead = (message: Message) => {
  const { _id, conversationId } = message;
  const ref = useRef<HTMLDivElement>(null);
  const token = useAuthStore((state) => state.accessToken);
  useEffect(() => {
    const element = ref.current;
    if (!element || !token) return;
    let visible = false;
    let dwell: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(dwell);
      if (
        visible &&
        document.visibilityState === "visible" &&
        document.hasFocus()
      )
        dwell = setTimeout(
          () => queueMessageReceipt({ _id, conversationId }, true),
          350,
        );
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible =
          entry.isIntersecting &&
          entry.intersectionRect.height >=
            Math.min(120, entry.boundingClientRect.height / 2);
        check();
      },
      { threshold: [0, 0.1, 0.5, 1] },
    );
    observer.observe(element);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    return () => {
      observer.disconnect();
      clearTimeout(dwell);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
    };
  }, [_id, conversationId, token]);
  return ref;
};
