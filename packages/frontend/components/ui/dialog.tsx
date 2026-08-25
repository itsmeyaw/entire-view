import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

function Dialog({ ...props }: DialogPrimitive.Root.Props) { return <DialogPrimitive.Root data-slot="dialog" {...props} />; }
function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) { return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />; }
function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) { return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />; }
function DialogBackdrop({ ...props }: DialogPrimitive.Backdrop.Props) { return <DialogPrimitive.Backdrop data-slot="dialog-backdrop" {...props} />; }
function DialogContent({ ...props }: DialogPrimitive.Popup.Props) { return <DialogPrimitive.Popup data-slot="dialog-content" {...props} />; }
function DialogTitle({ ...props }: DialogPrimitive.Title.Props) { return <DialogPrimitive.Title data-slot="dialog-title" {...props} />; }
function DialogClose({ ...props }: DialogPrimitive.Close.Props) { return <DialogPrimitive.Close data-slot="dialog-close" {...props} />; }

export { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogPortal, DialogTitle, DialogTrigger };
