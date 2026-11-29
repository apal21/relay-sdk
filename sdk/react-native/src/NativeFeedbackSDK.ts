import type { TurboModule, CodegenTypes } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export type SubmitRequested = {
  attemptId: string;
  reportJson: string;
  screenshotUri: string;
};
export type SubmitCancelled = { attemptId: string };

export interface Spec extends TurboModule {
  initialize(configJson: string): Promise<void>;
  refreshConfiguration(): Promise<void>;
  open(optionsJson: string): Promise<string>;
  invoke(optionsJson: string): Promise<string>;
  close(): Promise<void>;
  replaceContext(contextJson: string): Promise<void>;
  clearContext(): Promise<void>;
  setScreenshotEnabled(enabled: boolean): Promise<void>;
  setShakeEnabled(enabled: boolean): Promise<void>;
  shutdown(): Promise<void>;
  completeSubmit(attemptId: string, success: boolean, errorMessage: string): Promise<void>;
  readonly onSubmitRequested: CodegenTypes.EventEmitter<SubmitRequested>;
  readonly onSubmitCancelled: CodegenTypes.EventEmitter<SubmitCancelled>;
}

export default TurboModuleRegistry.get<Spec>('FeedbackSDK');
