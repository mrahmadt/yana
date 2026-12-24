import { registerRootComponent } from 'expo';
import { App } from './src/App';
// Before the app's own screens: a push starts the app without them.
import './src/push';

registerRootComponent(App);
