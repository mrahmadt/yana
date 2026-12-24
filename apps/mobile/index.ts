import { registerRootComponent } from 'expo';
import { App } from './src/App';
// Here, as a push or an arrival at a place starts the app without its screens.
import './src/places';
import './src/push';

registerRootComponent(App);
