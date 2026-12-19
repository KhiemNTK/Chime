import api from "@/lib/axios";
import type { Friend, FriendRequest } from "@/types/user";

export interface FriendDirectory {
  friends: Friend[];
  received: FriendRequest[];
  sent: FriendRequest[];
}

export const friendService = {
  async findByUsername(username: string) {
    const { data } = await api.get<{ user: Friend | null }>("/users/search", {
      params: { username },
    });
    return data.user;
  },

  async loadDirectory(signal: AbortSignal): Promise<FriendDirectory> {
    const [friends, requests] = await Promise.all([
      api.get<{ formattedFriends: Friend[] }>("/friends", { signal }),
      api.get<Pick<FriendDirectory, "received" | "sent">>("/friends/requests", {
        signal,
      }),
    ]);
    return { friends: friends.data.formattedFriends, ...requests.data };
  },

  async sendRequest(to: string) {
    await api.post("/friends/requests", { to });
  },

  async respondToRequest(requestId: string, response: "accept" | "decline") {
    await api.post(`/friends/requests/${requestId}/${response}`);
  },
};
