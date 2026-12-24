# Crash note

iOS only. When a native exception ends the app, this module saves its name, reason and stack to `deepseekbot-last-exception.json` in the app's Documents folder, then runs the handler that was there before. The file never leaves the phone by itself.

React Native 0.88 puts the module and method in the reason (`WebSocketModule.connect raised an exception: …`) and keeps the first exception in `userInfo`. Apple's crash logs omit both, so every such crash looks the same there (#6315, #6382).

`src/host/error-report.ts` reads the file at the next launch and shows it as Settings → About → Last error. When a JavaScript error was saved within ten seconds of the exception, that report wins, because it has the JavaScript stack.
