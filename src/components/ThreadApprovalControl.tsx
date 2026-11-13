import { useState } from "react";
import { createPortal } from "react-dom";

import { approvalModeFor, type ApprovalMode } from "../../shared/approval-mode";
import { useStore, type Bot } from "@/state/store";
import { ApprovalModeSelector } from "./ApprovalModeSelector";
import { useDesktopCapabilities } from "./DesktopCapabilities";
import { FullAccessWarning } from "./FullAccessWarning";
import { LocalComputerAutoWarning } from "./LocalComputerAutoWarning";

/** Whether this window may grant Full access or Custom to a conversation:
 * only the packaged desktop app, never a paired remote client. */
export function useTrustedThreadAccess(): boolean {
  const { capabilities } = useDesktopCapabilities();
  const remoteClient = window.ogb?.remoteClient?.active === true;
  return Boolean(!remoteClient && window.ogb?.approvals && capabilities.host.packaged);
}

/** The conversation's approval level with the warnings its riskier choices
 * need: Full access always confirms, and Auto confirms when the bot can drive
 * this computer. Used beside the composer and in the chat header. */
export function ThreadApprovalControl({
  bot,
  pill = false,
  menuDirection,
  align,
  onManageCommandAllowlist,
}: {
  /** The bot as seen in one conversation (`currentTaskBot`). */
  bot: Bot;
  pill?: boolean;
  menuDirection?: "up" | "down";
  align?: "left" | "right";
  onManageCommandAllowlist?: () => void;
}) {
  const { state, dispatch } = useStore();
  const trusted = useTrustedThreadAccess();
  const [warning, setWarning] = useState<{ mode: "auto" | "full"; botId: string; threadId: string } | null>(null);
  const engine = state.instances.find((instance) => instance.instanceId === bot.modelSelection.instanceId);
  if (!engine || window.ogb?.remoteClient?.active === true) return null;

  const select = (mode: ApprovalMode) => {
    if (bot.busy || mode === approvalModeFor(bot)) return;
    if ((mode === "full" || mode === "custom") && !trusted) return;
    if (mode === "full") {
      setWarning({ mode, botId: bot.id, threadId: bot.threadId });
      return;
    }
    // Safe Auto still needs its dedicated warning when it can drive the host.
    if (mode === "auto" && bot.computer === "local") {
      setWarning({ mode: "auto", botId: bot.id, threadId: bot.threadId });
      return;
    }
    dispatch({ type: "updateTask", botId: bot.id, threadId: bot.threadId, patch: { approvalMode: mode } });
  };

  return (
    <>
      <ApprovalModeSelector
        approvalMode={bot.approvalMode}
        autoApprove={bot.autoApprove}
        providerName={engine.displayName}
        driverKind={engine.driverKind}
        onSelect={select}
        disabled={Boolean(bot.busy)}
        trustedModesAvailable={trusted}
        onManageCommandAllowlist={onManageCommandAllowlist}
        pill={pill}
        {...(menuDirection ? { menuDirection } : {})}
        {...(align ? { align } : {})}
      />
      {/* Portalled: the header's glass and transforms would trap a fixed overlay. */}
      {typeof document !== "undefined" && createPortal(<>
      <FullAccessWarning
        open={warning?.mode === "full"}
        scope="thread"
        onCancel={() => setWarning(null)}
        onConfirm={() => {
          const target = warning;
          setWarning(null);
          if (target?.mode !== "full" || !trusted) return;
          dispatch({ type: "updateTask", botId: target.botId, threadId: target.threadId,
            patch: { approvalMode: "full", confirmFullAccess: true } });
        }}
      />
      <LocalComputerAutoWarning
        open={warning?.mode === "auto"}
        onCancel={() => setWarning(null)}
        onConfirm={() => {
          const target = warning;
          setWarning(null);
          if (target?.mode !== "auto") return;
          dispatch({ type: "updateTask", botId: target.botId, threadId: target.threadId,
            patch: { approvalMode: "auto", acknowledgeLocalAuto: true } });
        }}
      />
      </>, document.body)}
    </>
  );
}
