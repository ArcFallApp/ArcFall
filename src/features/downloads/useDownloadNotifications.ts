import { useCallback } from "react";

type PushNotification = (notification: {
  id?: string;
  message: string;
  type: "success" | "error" | "warning";
  placement?: "top" | "bottom";
  durationMs?: number;
}) => void;

export const useDownloadNotifications = ({ pushNotification }: { pushNotification: PushNotification }) => {
  const notify = useCallback(
    (message: string, type: "success" | "error" | "warning" = "success") =>
      pushNotification({ id: `${type}-${Date.now()}`, message, type }),
    [pushNotification]
  );

  return { notify };
};
