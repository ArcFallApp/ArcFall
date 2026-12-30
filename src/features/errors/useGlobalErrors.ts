import { useEffect } from "react";
import { initializeGlobalErrorHandling, subscribeToGlobalErrors } from "../../lib/errorHandler";

type PushNotification = (notification: {
  id?: string;
  message: string;
  type: "success" | "error" | "warning";
  placement?: "top" | "bottom";
  durationMs?: number;
}) => void;

type UseGlobalErrorsParams = {
  pushNotification: PushNotification;
  t: (key: string) => string;
};

export const useGlobalErrors = ({ pushNotification, t }: UseGlobalErrorsParams) => {
  useEffect(() => {
    const cleanupGlobalErrorHandling = initializeGlobalErrorHandling();
    const cleanupSubscription = subscribeToGlobalErrors(event => {
      const message =
        event.type === "error"
          ? event.message || t("notification.messages.unexpectedError")
          : event.message;

      pushNotification({
        id: `${event.type === "error" ? "err" : "rej"}-${Date.now()}`,
        message,
        type: "error"
      });
    });

    return () => {
      cleanupSubscription();
      cleanupGlobalErrorHandling();
    };
  }, [pushNotification]);
};
