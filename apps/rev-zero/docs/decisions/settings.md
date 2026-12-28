# Decisions: settings

## D160: The settings are a list of parts, each a page. On a wide screen the list and the page stand side by side. One `SettingsPage` case adds a part everywhere

A part is there only when it holds something that works. Notifications and a choice of accounts are left out, because Rev0 has neither.

## D161: The person can write instructions for every project and for one, and give a project up to eight pictures or texts. They go with every request

The assistant sees them in its own instructions and before the conversation, so the provider keeps them between requests. It can write the instructions down itself when asked to remember something (`set_instructions`).

## D162: Usage is read from Tau's own books each time it is shown: `/v1/billing/usage`, `credits` and `entitlements`

The app counts nothing itself, so it can never disagree with the bill. When Tau cannot say, the app says that, and never shows zero.

## D224: Feature flags has a switch for debugging, off at first. With it on, a project's settings offer a zip of the project

A fault that depends on one model could not be looked into, because the model and the record of what the agents did exist only on the person's device. The zip is the project's folder as it is: the model's files, the changed values, `project.json` with its settings, the conversation, the agents' work with the pictures they saw, and what the person added. `about.json` says the rest: every value in force, why a build failed, the version of the app and the device. The turning picture stays out, because it is large and can be drawn again.

The account is not in the folder, and nothing is read from anywhere else. The one thing in it about other projects is the list of them that an assistant is told, which an unfinished turn keeps, so those lines are taken out. The page says what is in the zip before it can be shared, and nothing leaves the device unless the person shares it.

To look into one, copy `project` from the zip into the app's `Projects` folder under the id in `about.json`.
