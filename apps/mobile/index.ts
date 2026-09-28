// v0.31 (ADR-0048): the app's entry. `expo-router/entry` was `main` until the share
// target needed a headless task, and a headless task has to be registered while the
// bundle is being evaluated, before any screen exists: `ShareDrainTaskService` can
// start React Native with no Activity at all, and then no component ever mounts.
//
// expo-router's entry goes first, unchanged, so the app starts exactly as it did.
import 'expo-router/entry';

import { AppRegistry } from 'react-native';

import { SHARE_TASK_KEY, shareDrainTask } from './src/lib/share-task';

AppRegistry.registerHeadlessTask(SHARE_TASK_KEY, () => shareDrainTask);
