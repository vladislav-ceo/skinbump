export type NotificationTone = 'success' | 'error' | 'warning' | 'info' | 'pending';
export type NotificationCategory = 'payment' | 'round' | 'inventory' | 'bonus' | 'account' | 'system';

export type NotificationMessage = {
  category: NotificationCategory;
  tone: NotificationTone;
  title: string;
  detail?: string | null;
  href?: string | null;
};

export type NotificationEntry = NotificationMessage & {
  id: string;
  created_at: string;
  read_at: string | null;
};

export type NotificationInbox = {
  entries: NotificationEntry[];
  unreadEntries: NotificationEntry[];
  unread: number;
  asOf: string;
};

export const notificationBroadcastLimits = { title: 80, detail: 400 };

export type NotificationBroadcasts = {
  players: number;
  entries: {
    id: string;
    title: string;
    detail: string;
    recipients: number;
    actor: string;
    created_at: string;
  }[];
};
