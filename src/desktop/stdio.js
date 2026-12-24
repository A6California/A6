/**
 * The packaged app can be launched from a shell. If that shell pipes output to
 * a reader that exits first, console.log must not take the app down with EPIPE.
 */
export function ignoreBrokenPipe(stream) {
  if (!stream?.on) return () => {}
  const onError = (error) => {
    if (error?.code !== 'EPIPE') throw error
  }
  stream.on('error', onError)
  return () => stream.off?.('error', onError)
}
