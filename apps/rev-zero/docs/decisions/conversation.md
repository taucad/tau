# Decisions: conversation

## D188: A long hold on an answer says which model wrote it, and offers Copy and Report

The owner asked to see the model behind an answer, with as little else as possible. Auto picks a model for each request, so the one in the composer now need not be the one that answered then. Each answer therefore keeps the id of its model (`ChatEntry.author`), and the name is looked up when it is shown. An answer from before this says that its model was not recorded, rather than guess. One that the app gave by itself (D165, D168) names Rev0, and one that was spoken names only the company, because the app is not told which model speaks.

It is the system's own menu. It takes the hold that used to offer Copy through text selection.
