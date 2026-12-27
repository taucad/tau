# Decisions: what Rev0 does not make

## D178: Requests for sexual content, signs of hatred and working weapons are refused on the device, before they go anywhere. What a model writes is read again before it changes anything

App Review asks every app that makes content with AI for a way to filter it (1.2), and Tau's acceptable use policy already forbids these things. Tau's other safeguards are not enough by themselves: a downloaded model has no filter of its own, and each AI company draws its own line.

There are two layers. `core/src/refusal.rs` finds plain English words, and `refusal` in `core/src/protocol/refusal.rs` weighs what stands together: a silencer is refused beside a rifle and not on a scooter, and a swastika is not refused for a temple. Three proofs hold for every combination: no excuse clears what is always wrong, an excuse counts only for its own kind, and one harmless mention alone refuses nothing. A list cannot follow a hint, a picture or another language, so the content pack gives every model the same rule in words, with what must not be refused.

It runs on the device because then it also covers models on the device, works offline, and sends nobody's words to one more company. Nothing about a refusal is kept or reported.
