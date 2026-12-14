import { create } from 'zustand';
import { networkBlocked, type NetworkStatus, type RelayStatus } from '../../../shared/network';

// ─── Can users get in? ───
// Shared by the Network page, Deploy locally and the sidebar, so the sign there always says what the page says.

interface NetworkState {
  status: NetworkStatus | null;
  relay: RelayStatus | null;
}

export const useNetwork = create<NetworkState>(() => ({ status: null, relay: null }));
let relayEpoch = 0;
const emptyRelay: RelayStatus = { relay: null, state: 'none', nodeIds: [], otherNodes: 0 };

export function resetRelayStatus(): void {
  relayEpoch++;
  useNetwork.setState({ relay: null });
}

export const useNetworkBlocked = (): boolean => useNetwork((s) => networkBlocked(s.status, s.relay));

export async function readNetwork(fresh = false, full = false): Promise<NetworkStatus> {
  const status = await window.api.network.status(fresh, full);
  useNetwork.setState({ status });
  return status;
}

export async function readRelay(): Promise<RelayStatus> {
  const epoch = relayEpoch;
  const relay = await window.api.relay.status();
  if (relayEpoch !== epoch) return emptyRelay;
  useNetwork.setState({ relay });
  return relay;
}
