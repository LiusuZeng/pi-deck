import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

const focusableSelector =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A small body-portal modal for destructive workflow-editor decisions. */
export function WorkflowConfirmationDialog(props: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  opener: HTMLElement | null;
  onCancel(): void;
}): ReactNode {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    (
      dialog.querySelector(
        "[data-workflow-confirmation-default]",
      ) as HTMLElement | null
    )?.focus();

    const inerted = Array.from(document.body.children)
      .filter((element) => element !== dialog)
      .map((element) => ({
        element,
        hadInert: element.hasAttribute("inert"),
      }));
    inerted.forEach(({ element }) => element.setAttribute("inert", ""));
    const keepFocusInside = (event: Event) => {
      if (dialog.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      (
        dialog.querySelector(
          "[data-workflow-confirmation-default]",
        ) as HTMLElement | null
      )?.focus();
    };
    document.addEventListener("focusin", keepFocusInside, true);
    document.addEventListener("pointerdown", keepFocusInside, true);
    document.addEventListener("click", keepFocusInside, true);
    return () => {
      document.removeEventListener("focusin", keepFocusInside, true);
      document.removeEventListener("pointerdown", keepFocusInside, true);
      document.removeEventListener("click", keepFocusInside, true);
      inerted.forEach(({ element, hadInert }) => {
        if (!hadInert) element.removeAttribute("inert");
      });
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      if (props.opener?.isConnected) props.opener.focus();
    };
  }, [props.opener]);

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
      className="workflow-confirmation-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="workflow-confirmation-title"
      aria-describedby="workflow-confirmation-description"
      onCancel={(event) => {
        event.preventDefault();
        props.onCancel();
      }}
      onKeyDown={trapFocus}
    >
      <h3 id="workflow-confirmation-title">{props.title}</h3>
      <div id="workflow-confirmation-description">{props.description}</div>
      <div className="workflow-form-actions">{props.children}</div>
    </dialog>,
    document.body,
  );
}
