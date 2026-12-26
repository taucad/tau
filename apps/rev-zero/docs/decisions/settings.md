# Decisions: settings

## D160: The settings are a list of parts, each a page. On a wide screen the list and the page stand side by side. One `SettingsPage` case adds a part everywhere

A part is there only when it holds something that works. Notifications and a choice of accounts are left out, because Rev0 has neither.

## D161: The person can write instructions for every project and for one, and give a project up to eight pictures or texts. They go with every request

The assistant sees them in its own instructions and before the conversation, so the provider keeps them between requests. It can write the instructions down itself when asked to remember something (`set_instructions`).

## D162: Usage is read from Tau's own books each time it is shown: `/v1/billing/usage`, `credits` and `entitlements`

The app counts nothing itself, so it can never disagree with the bill. When Tau cannot say, the app says that, and never shows zero.
