export async function pullUntilAgendaWorkspaceIsCurrent(pullWorkspace, maxAttempts = 4) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const outcome = await pullWorkspace();
    if (outcome?.status === 'CLOSED') return { status: 'CLOSED' };
    if (outcome?.status === 'OFFLINE') return { status: 'UNAVAILABLE' };
    if (outcome?.status === 'OK' && outcome.applied === 0) return { status: 'READY' };
    if (outcome?.status !== 'OK' && outcome?.status !== 'RESYNCED') return { status: 'UNAVAILABLE' };
  }
  return { status: 'UNAVAILABLE' };
}
