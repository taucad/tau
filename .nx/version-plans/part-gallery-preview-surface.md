---
workbench-panes: minor
---

Rebuild `PartGallery` on the Preview Surface Policy: a large inset sheet that closes from its margin, one header row (format badge, part picker, place in the model, "N of M", previous and next, download, a More menu holding every part verb, a side panel toggle on `I`), and a side panel on the end edge. A host passes its own panels, such as its chat (`chatPanelId`), through the new `sidePanels` prop; they follow the part's Properties, which open by default, and "Add to chat" opens the chat panel and keeps the gallery open. The strip of part tiles along the stage's foot is replaced by the part picker.
