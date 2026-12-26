# Decisions: model families

## D155: A model's supplier, which its id begins with, says which of Tau's three wires it takes (`Wire` in `App/Agent/Gateway.swift`)

Claude takes Anthropic's Messages, GPT and Grok take OpenAI's Responses, and Gemini, Kimi, GLM, MiniMax and DeepSeek take chat completions. Every request is still composed once, for Anthropic's wire, and only its envelope changes on the way out. A supplier the app does not know stays out of the list, because its models could not answer.

## D156: What a model said and called goes back to it exactly in its own wire's form, for the rest of that turn only

Gemini refuses the next step when the signature on its tool call is missing, and open models go on from what they thought. The assembler therefore keeps the whole message. Later turns carry words alone, so another model can take over at any request.

## D157: A model that cannot see is not offered `look_at_model`, and reads where a picture was

GLM 5.3 and DeepSeek V4 Pro take text only, and Tau refuses a request to them that holds a picture. Tau's list says what each model takes. They still get every measurement of a build, and their line in the selector says that they cannot see pictures.
