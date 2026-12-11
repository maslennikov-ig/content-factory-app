export interface Web3ProviderInterface {
  onComplete: (code: string, state: string) => void;
  onConnected?: () => void;
  nonce: string;
}
