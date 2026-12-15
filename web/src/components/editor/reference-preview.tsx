import { PlayIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

import { useMessages } from "../../i18n/index.ts";

interface ReferencePreviewProps {
  src: string;
  name: string;
  onOpen: () => void;
}

export function ReferencePreview({ src, name, onOpen }: ReferencePreviewProps) {
  const label = useMessages().attachments.playReference(name);

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) onOpen();
      }}
    >
      <DialogTrigger
        render={<Button variant="secondary" pill size="icon-xs" />}
        className="absolute top-1.5 left-1.5"
        aria-label={label}
        title={label}
      >
        <PlayIcon />
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogTitle>
          <span className="block truncate pr-8" title={name}>
            {name}
          </span>
        </DialogTitle>
        {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- a downloaded clip may have no caption track */}
        <video
          src={src}
          aria-label={name}
          controls
          playsInline
          autoPlay
          className="max-h-[70vh] w-full rounded-2xl bg-muted object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}
