import { create } from "zustand";
import { toast } from "sonner";
import { authService } from "@/services/authService";
import type { AuthState } from "@/types/store";
import { persist } from "zustand/middleware";
import { useThemeStore } from "./useThemeStore";
import { useChatStore } from "./useChatStore";
import { isTemporaryHttpError } from "@/lib/httpErrors";
import { messageOutbox } from "@/lib/messageOutbox";
import { chatSyncCache } from "@/lib/chatSyncCache";
import { timelinePositions } from '@/lib/timelinePosition';

let sessionGeneration = 0;
let refreshRequest: Promise<void> | undefined;
const signOutKey = "chime-signed-out";

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      accessToken: null,
      user: null,
      loading: false,

      offlineSession: false,
      clearState: () => {
        const userId = get().user?._id;
        if (userId) timelinePositions.clear(userId);
        sessionGeneration++;
        refreshRequest = undefined;
        set({ accessToken: null, user: null, loading: false, offlineSession: false });
        useChatStore.getState().reset();
        useChatStore.persist.clearStorage();
        sessionStorage.clear();
      },

      signUp: async (username, password, firstName, lastName, email) => {
        try {
          set({ loading: true });
          //call API to sign up
          await authService.signUp(
            username,
            password,
            firstName,
            lastName,
            email,
          );
          toast.success("Signed up successfully! Please log in.");
        } catch (error) {
          console.error(error);
          toast.error("Error signing up");
        } finally {
          set({ loading: false });
        }
      },

      signIn: async (username, password) => {
        try {
          get().clearState();
          set({ loading: true });

          const { accessToken } = await authService.signIn(username, password);
          const user = await authService.fetchMe(accessToken);
          localStorage.removeItem(signOutKey);
          set({ accessToken, user });
          toast.success("Signed in successfully!");
        } catch (error) {
          console.error(error);
          toast.error("Invalid username or password");
        } finally {
          set({ loading: false });
        }
      },

      signOut: async () => {
        const userId = get().user?._id;
        try {
          useThemeStore.getState().setTheme(false);
          get().clearState();
          localStorage.setItem(signOutKey, "1");
          await Promise.all([
            authService.signOut(),
            userId && messageOutbox.clear(userId).catch(() => toast.error("Could not clear queued messages from this device.")),
            userId && chatSyncCache.clear(userId).catch(() => toast.error("Could not clear offline history from this device.")),
          ]);
          toast.success("Signed out successfully!");
        } catch (error) {
          console.error(error);
          toast.error("Error signing out! Try again.");
        }
      },

      refresh: () => {
        if (localStorage.getItem(signOutKey)) {
          if (get().user || get().accessToken) get().clearState();
          return Promise.resolve();
        }
        if (refreshRequest) return refreshRequest;
        const generation = sessionGeneration;
        const openOffline = (userId: string) => {
          useChatStore.setState(({ conversations, activeConversationId }) => {
            const accessible = conversations.filter(({ participants }) =>
              participants.some(({ _id }) => _id === userId),
            );
            return {
              conversations: accessible,
              activeConversationId: accessible.some(({ _id }) => _id === activeConversationId)
                ? activeConversationId : null,
            };
          });
          set({ accessToken: null, offlineSession: true });
        };
        const cachedUser = get().user;
        if (cachedUser && !navigator.onLine) {
          openOffline(cachedUser._id);
          return Promise.resolve();
        }
        refreshRequest = (async () => {
          try {
            const accessToken = await authService.refresh();
            const user = await authService.fetchMe(accessToken);
            if (generation !== sessionGeneration) return;
            if (get().user?._id !== user._id) useChatStore.getState().reset();
            set({ accessToken, user, offlineSession: false });
          } catch (error) {
            if (generation !== sessionGeneration) return;
            if (isTemporaryHttpError(error) && cachedUser) {
              openOffline(cachedUser._id);
            } else {
              get().clearState();
            }
            throw error;
          } finally {
            if (generation === sessionGeneration) refreshRequest = undefined;
          }
        })();
        return refreshRequest;
      },
    }),
    {
      name: "auth-storage", // name of the item in the storage (must be unique
      partialize: (state) => ({ user: state.user }), // do not persist loading state
    },
  ),
);
