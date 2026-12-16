import { useState } from "react";
import type { Attachment } from "@workbench/contracts";
import { Lightbox, Thumb, asPicture, pictureIndex, usePictures } from "./Attachments.tsx";

// 0.6.4 W5: pictures that come one after another (a request's screenshots, pictures a step made or looked at) are one
// horizontal strip of thumbnails of one height (--picture-h, tokens.css), scrolling sideways when they do not fit; a lone
// picture is drawn at the same height. A click opens the app's one viewer at that picture (it pages through the
// conversation's pictures, audit #137; the strip's are consecutive there).

export function PictureStrip({ attachments }: { attachments: Attachment[] }) {
  const pictures = usePictures(attachments.map(asPicture));
  const [shown, setShown] = useState<number | null>(null);
  if (!attachments.length) return null;
  return (
    <div className="picture-strip" role="list" aria-label={`그림 ${attachments.length}장`} data-count={attachments.length}>
      {attachments.map((attachment) => (
        <span key={attachment.id} role="listitem" className="picture-strip-item">
          <Thumb attachment={attachment} onOpen={() => setShown(pictureIndex(pictures, attachment.id))} />
        </span>
      ))}
      {shown !== null && pictures[shown] ? <Lightbox pictures={pictures} index={shown} onSelect={setShown} onClose={() => setShown(null)} /> : null}
    </div>
  );
}
