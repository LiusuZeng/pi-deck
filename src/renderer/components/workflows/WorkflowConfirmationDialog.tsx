import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

const focusableSelector =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const modalSelector = "[data-workflow-confirmation-dialog]";

type InertOwner = { hadInert: boolean; owners: Set<symbol> };

// Confirmation dialogs are intentionally independent React mounts: a pending
// JSON decision can be replaced while a stale caller unmounts. Keep the small
// body-portal concern here rather than making the app's overlays global.
const inertOwners = new Map<HTMLElement, InertOwner>();
const openDialogs: HTMLDialogElement[] = [];

function defaultFocus(dialog: HTMLDialogElement): void {
  (
    dialog.querySelector(
      "[data-workflow-confirmation-default]",
    ) as HTMLElement | null
  )?.focus();
}

function acquireInertBackground(dialog: HTMLDialogElement): symbol {
  const owner = Symbol("workflow-confirmation");
  openDialogs.push(dialog);
  for (const element of Array.from(document.body.children).filter(
    (candidate): candidate is HTMLElement => candidate instanceof HTMLElement,
  )) {
    // Other confirmations must remain accessible to the top-dialog manager;
    // native modal stacking handles their visual/input order.
    if (element === dialog || element.matches(modalSelector)) continue;
    let record = inertOwners.get(element);
    if (!record) {
      record = { hadInert: element.hasAttribute("inert"), owners: new Set() };
      inertOwners.set(element, record);
    }
    record.owners.add(owner);
    element.setAttribute("inert", "");
  }
  return owner;
}

function releaseInertBackground(
  dialog: HTMLDialogElement,
  owner: symbol,
): void {
  const index = openDialogs.indexOf(dialog);
  if (index !== -1) openDialogs.splice(index, 1);
  for (const [element, record] of inertOwners) {
    record.owners.delete(owner);
    if (record.owners.size !== 0) continue;
    if (!record.hadInert) element.removeAttribute("inert");
    inertOwners.delete(element);
  }
}

function topDialog(): HTMLDialogElement | undefined {
  return openDialogs.at(-1);
}

/** A small native body-portal modal for destructive workflow-editor decisions. */
export function WorkflowConfirmationDialog(props: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  opener: HTMLElement | null;
  onCancel(): void;
}): ReactNode {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef(props.opener);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const owner = acquireInertBackground(dialog);
    try {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } catch {
      // jsdom and a replaced/stale native dialog can reject showModal. The
      // portal/inert fallback remains modal for keyboard and pointer input.
      dialog.setAttribute("open", "");
    }
    defaultFocus(dialog);
    const keepFocusInside = (event: Event) => {
      // Only the top confirmation owns focus and background interception.
      // Otherwise an older dialog would steal events from its replacement.
      const target = event.target as Node;
      // Chromium retargets native <dialog>::backdrop events at the dialog
      // itself. Treat that as outside too, so a backdrop hit cannot leave the
      // dialog element (rather than its safe action) focused.
      if (
        topDialog() !== dialog ||
        (dialog.contains(target) && target !== dialog)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      defaultFocus(dialog);
    };
    document.addEventListener("focusin", keepFocusInside, true);
    document.addEventListener("pointerdown", keepFocusInside, true);
    document.addEventListener("click", keepFocusInside, true);
    return () => {
      const wasTop = topDialog() === dialog;
      document.removeEventListener("focusin", keepFocusInside, true);
      document.removeEventListener("pointerdown", keepFocusInside, true);
      document.removeEventListener("click", keepFocusInside, true);
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      releaseInertBackground(dialog, owner);
      const remaining = topDialog();
      if (wasTop && remaining) defaultFocus(remaining);
      else if (wasTop && openerRef.current?.isConnected)
        openerRef.current.focus();
      // Navigation may unmount the control that opened the decision. Never
      // leave focus on a detached node in that case; body is the stable
      // connected fallback shared by every renderer route.
      else if (wasTop) document.body.focus();
    };
  }, [openerRef]);

  const trapFocus = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(focusableSelector) ?? [],
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      data-workflow-confirmation-dialog
      className="workflow-confirmation-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        props.onCancel();
      }}
      onKeyDown={trapFocus}
    >
      <h3 id={titleId}>{props.title}</h3>
      <div id={descriptionId}>{props.description}</div>
      <div className="workflow-form-actions">{props.children}</div>
    </dialog>,
    document.body,
  );
}
