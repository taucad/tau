# Decisions: models on this device

D90 to D95 are in the [charter](../charter.md).

## D96: What is said to a model on this device, and what it says, is marked and never sent to Tau

The person was told that it stays here, and they can pick one of Tau's models later. That one gets the model on the screen, because the request is about it, and none of those words. The marks are kept with the project (`ChatEntry.staysHere`).

## D97: When Tau cannot answer under Auto, the app offers a model on this device for that one request. It never switches by itself

A model here is clearly simpler, so the person should know which one answers. Tau cannot answer when the app is offline or signed out, the account has no credit, the person has not allowed the company behind the model, or the service fails. With pictures nothing is offered, because no model here sees them.
