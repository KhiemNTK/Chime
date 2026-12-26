import { BrowserRouter, Routes, Route } from "react-router";
import SignInPage from "@/pages/SignInPage";
import SignUpPage from "@/pages/SignUpPage";
import ChatAppPage from "@/pages/ChatAppPage";
import { Toaster } from "sonner";
import ProtectedRoute from "@/components/auth/ProtectedRoute";
import { useThemeStore } from "@/stores/useThemeStore";
import { useAuthStore } from "@/stores/useAuthStore";
import { useSocketStore } from "@/stores/useSocketStore";
import { lazy, Suspense, useEffect } from "react";
import VoiceCallDialog from "@/components/chat/VoiceCallDialog";
import { syncMessageOutbox, useChatStore } from "@/stores/useChatStore";
import { flushMessageReceipts } from "@/lib/messageReceipts";

const ModerationPage = lazy(() => import("@/pages/ModerationPage"));
const FeedPage = lazy(() => import("@/pages/FeedPage"));

function App() {
  const { isDark, setTheme } = useThemeStore();
  const { accessToken } = useAuthStore();
  const userId = useAuthStore((state) => state.user?._id);
  const { connectSocket, disconnectSocket } = useSocketStore();

  useEffect(() => {
    setTheme(isDark);
  }, [isDark, setTheme]);

  useEffect(() => {
    if (accessToken) {
      connectSocket();
    }

    return () => disconnectSocket();
  }, [accessToken, connectSocket, disconnectSocket]);

  useEffect(() => {
    if (!userId) return;
    const sendQueued = () => { void syncMessageOutbox(true); void flushMessageReceipts(); };
    sendQueued();
    window.addEventListener("online", sendQueued);
    return () => window.removeEventListener("online", sendQueued);
  }, [accessToken, userId]);

  useEffect(() => {
    if (!accessToken) return;
    const catchUp = () => {
      const state = useChatStore.getState();
      if (navigator.onLine && document.visibilityState === "visible" && state.activeConversationId)
        void state.syncConversation(state.activeConversationId);
    };
    const interval = window.setInterval(catchUp, 20_000);
    document.addEventListener("visibilitychange", catchUp);
    window.addEventListener("online", catchUp);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", catchUp);
      window.removeEventListener("online", catchUp);
    };
  }, [accessToken]);

  return (
    <>
      <Toaster richColors />
      {accessToken && <VoiceCallDialog />}
      <BrowserRouter>
        <Routes>
          {/*Public routes */}
          <Route path="/signin" element={<SignInPage />} />

          <Route path="/signup" element={<SignUpPage />} />

          {/*Protected routes}*/}
          <Route element={<ProtectedRoute />} >
            <Route path="/" element={<ChatAppPage />} />
            <Route path="/feed/:postId?" element={<Suspense fallback={<p role="status" className="p-6">Loading feed…</p>}><FeedPage /></Suspense>} />
            <Route
              path="/moderation"
              element={
                <Suspense fallback={<p role="status" className="p-6">Loading moderation…</p>}>
                  <ModerationPage />
                </Suspense>
              }
            />
          </Route>
        </Routes>
      </BrowserRouter>
    </>
  );
}

export default App;
