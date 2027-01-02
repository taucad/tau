# Decisions: settings

## D160: The settings are a list of parts, each a page. On a wide screen the list and the page stand side by side. One `SettingsPage` case adds a part everywhere

A part is there only when it holds something that works. A choice of accounts is left out, because Rev0 has none. Notifications came with D286.

## D161: The person can write instructions for every project and for one, and give a project up to eight pictures or texts. They go with every request

The assistant sees them in its own instructions and before the conversation, so the provider keeps them between requests. It can write the instructions down itself when asked to remember something (`set_instructions`).

## D162: Usage is read from Tau's own books each time it is shown: `/v1/billing/usage`, `credits` and `entitlements`

The app counts nothing itself, so it can never disagree with the bill. When Tau cannot say, the app says that, and never shows zero.

## D256: A project's usage page shows its tokens by kind and by session, and its credits as one number

The owner sent the usage page of the Claude app as the example, and asked for one row of credits and none for each model. The page of the whole account still has the models.

- **Everything comes from Tau's books** (D162). Tau records the tokens of each request, by kind, and the app adds up those of the project each time the page is opened. The credits come with the first page of a hundred requests, the tokens after the last. So tokens and credits also count what was used before this, and on other devices.
- **Who asked.** Each request now carries the number of the agent that asked, as `x-tau-chat-id`, beside the project's. It is a number only: titles stay on the device. Requests from before have none, and are one row that says so.
- **A helper counts for the session it helped**, because the person never gave it work. Sessions that are gone, and those after the first ten, are one row. So the rows add up to the total, which CI checks.
- **Cache hit** is the share of what the models read that came from the cache. What they wrote is no part of it.
- What a model on the device reads and writes is free and is not counted.

## D224: Feature flags has a switch for debugging, off at first. With it on, a project's settings offer a zip of the project

A fault that depends on one model could not be looked into, because the model and the record of what the agents did exist only on the person's device. The zip is the project's folder as it is: the model's files, the changed values, the project's settings, the conversation, the agents' work with the pictures they saw, and what the person added. `about.json` says the rest: every value in force, why a build failed, the version of the app and the device. The turning picture stays out, because it is large and can be drawn again.

The account is not in the folder, and nothing is read from anywhere else. The one thing in it about other projects is the list of them that an assistant is told, which an unfinished turn keeps, so those lines are taken out. The page says what is in the zip before it can be shared, and nothing leaves the device unless the person shares it.

To look into one, copy `project` from the zip into the app's `Projects` folder under the id in `about.json`.

## D1471: The Speed page is in the settings only while Debugging is on

The owner asked for it. Its figures help whoever looks into a slow model, and mean little to everybody else. What it reports is counted whether the switch is on or off, so a report also covers the time before.
