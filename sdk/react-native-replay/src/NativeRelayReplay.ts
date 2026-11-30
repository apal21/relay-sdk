import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';
export interface Spec extends TurboModule {
  create(optionsJson: string): string;
  attach(optionsJson: string): string;
  freeze(optionsJson: string): string;
  preview(optionsJson: string): string;
  getCurrentFPS(recorderId: string): number;
  materialize(leaseId: string): Promise<string>;
  release(leaseId: string): boolean;
  detach(attachmentId: string): boolean;
  clear(recorderId: string): boolean;
  destroy(recorderId: string): boolean;
}
export default TurboModuleRegistry.get<Spec>('RelayReplay');
