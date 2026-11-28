import { createElement, StrictMode } from 'react';
import { registerRootComponent } from 'expo';
import App from './App';

function Root() {
  return createElement(StrictMode, null, createElement(App));
}

registerRootComponent(Root);
