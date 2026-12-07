import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  getAppId(): string;
  createId(): string;
  collect(optionsJson: string): Promise<string>;
  inspectFiles(optionsJson: string): Promise<string>;
  capture(optionsJson: string): Promise<string>;
  uploadMultipart(optionsJson: string): Promise<string>;
  cancelMultipart(requestId: string): void;
  release(operationId: string): Promise<void>;
}

export default TurboModuleRegistry.get<Spec>('RelaySDK');
