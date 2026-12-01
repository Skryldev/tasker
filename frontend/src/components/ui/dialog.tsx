import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogClose = DialogPrimitive.Close;

/**
 * The DOM element of the open dialog's content, or `null` outside a dialog.
 * Popovers rendered inside a focus-trapping dialog (e.g. the Doran date
 * picker's calendar) must portal here instead of `document.body`, or the trap
 * pulls focus back out of them.
 */
const DialogPortalContext = React.createContext<HTMLElement | null>(null);

/** Container that in-dialog popovers should portal to. */
export function useDialogPortalContainer(): HTMLElement | null {
  return React.useContext(DialogPortalContext);
}

const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px]",
      "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = "DialogOverlay";

const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    wide?: boolean;
    /**
     * Whether the dialog scrolls as a whole (default). Pass `false` when the
     * caller renders its own fixed header / scrollable body / sticky footer
     * regions — then the dialog itself never scrolls and `overflow` stays
     * hidden, so fixed-positioned popovers (e.g. the date picker) are never
     * clipped by the scroll container.
     */
    scroll?: boolean;
  }
>(({ className, children, wide, scroll = true, ...props }, forwardedRef) => {
  const [contentNode, setContentNode] = React.useState<HTMLElement | null>(null);
  return (
    <DialogPrimitive.Portal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={(node) => {
          setContentNode(node);
          if (typeof forwardedRef === "function") forwardedRef(node);
          else if (forwardedRef) forwardedRef.current = node;
        }}
        className={cn(
          // Centered with `inset-0 m-auto` instead of translate transforms:
          // a transformed ancestor becomes the containing block for
          // `position: fixed` descendants, which silently re-anchors
          // viewport-positioned popovers (the date-picker calendar) relative
          // to the dialog box instead of the viewport.
          "fixed inset-0 z-50 m-auto flex h-fit flex-col rounded-sg border bg-card shadow-xl focus:outline-none",
          "max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] p-5",
          scroll ? "overflow-y-auto" : "overflow-hidden",
          "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          wide ? "max-w-2xl" : "max-w-md",
          className,
        )}
        {...props}
      >
        <DialogPortalContext.Provider value={contentNode}>
          {children}
          <DialogPrimitive.Close
            aria-label="Close dialog"
            className="absolute end-3.5 top-3.5 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </DialogPrimitive.Close>
        </DialogPortalContext.Provider>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
});
DialogContent.displayName = "DialogContent";

function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mb-4 flex flex-col gap-1", className)} {...props} />;
}

function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}

const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-base font-semibold leading-none", className)}
    {...props}
  />
));
DialogTitle.displayName = "DialogTitle";

const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-xs text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = "DialogDescription";

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
