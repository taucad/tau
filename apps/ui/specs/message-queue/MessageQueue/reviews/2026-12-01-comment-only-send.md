Comment pins: a draft whose only content is a comment with words can be sent. The model is unchanged.

```text
chat-textarea.tsx passes one new prop, `hasCommentWords`, to the desktop composer. That prop decides only whether
Send is enabled for a draft with no typed text and no attachments. The submit hook asks the same question before it
calls `onSubmit`, and resume is not offered while such a draft is there. Send also waits while a comment's picture is
being rendered, which joins the existing attachment wait.

MessageQueue.tla starts at the submitted gesture (`Persist`). It does not model what the person's draft holds, or
which drafts count as content. A comment-only send reaches the queue through the same `onSubmit` path as any other
draft, with the same command and delivery lock. Nothing in the delivery or persistence seam changes, and no action,
guard or invariant changes with it.
```

```sha256
c8928f96265309d0d412f94d23e8229589dc9b4a76d42f85e6ff68289c1e2849  apps/ui/app/components/chat/chat-textarea.tsx
```
