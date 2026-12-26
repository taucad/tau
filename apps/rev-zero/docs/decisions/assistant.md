# Decisions: the assistant at work

## D190: A request goes on while the person is in another app

The assistant's loop runs on the phone (D6), and iOS suspends an app a few seconds after it leaves the screen. That cut the connection, and the person came back to “The network connection was lost.” Each request to Tau now holds a continued-processing task of the system (`App/Agent/AwayWork.swift`), so answers arrive and models are built while the app is away. The system shows it on the Lock Screen and in the Dynamic Island, with a way to stop it. It says which step this is and what is being done, and at the end that the answer is ready or that the app has to be opened to go on. It never says the project's name or the person's words, because others can read a Lock Screen.

Nobody knows how long an answer takes, so its bar shows time and not work: half way after two minutes, and ever slower. The words beside it say how far the request really is. The system ends a task whose bar stands still.

A model on this device still stops when the person leaves, because it needs the graphics processor. For the same reason the assistant gets no pictures of the model while the app is away. It is told so, and goes by the measurements.

## D191: A step that broke off because the app was away is asked for again. A network that fails on the screen is still reported

The system may refuse the task, and can end it at any time. Nothing of a reply is acted on before all of it is there, so asking for the same step again repeats no change. Tau may charge for the part that was lost, so one step is asked for again three times at most, and then the person decides. `line_broke` in the core holds the rule.

The system does not say whether it ended a task or the person did on the Lock Screen. Going on alone could spend credit on something that was stopped on purpose, so the app then says that it stopped, and offers “Go on”.
