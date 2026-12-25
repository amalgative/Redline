import type { MessageKey } from "../../engine/i18n/runtime";
import { useT } from "../useT";

/** Localized dockable panel header label resolved via the active UI locale. */
export function PanelTitle({ id, suffix }: { id: MessageKey; suffix?: string }) {
  const t = useT();
  return (
    <>
      {t(id)}
      {suffix ?? ""}
    </>
  );
}
