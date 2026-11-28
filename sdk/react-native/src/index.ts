import NativeFeedbackSDK from './NativeFeedbackSDK';
import { createFeedbackClient } from './client';

export const Feedback = createFeedbackClient(NativeFeedbackSDK ?? null);
export default Feedback;
export type * from './types';
