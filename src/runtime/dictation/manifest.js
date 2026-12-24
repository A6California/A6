// Pinned to one Hugging Face commit each, so a file can never change under a
// sha256 that was checked once. CI caches the download by this file's hash.
const PARAKEET = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78'
const VAD = 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc'

export const SPEECH_MODEL = {
  id: 'parakeet-tdt-0.6b-v3-int8',
  label: 'Parakeet TDT 0.6B v3',
  files: [
    { name: 'encoder.int8.onnx', url: `${PARAKEET}/encoder.int8.onnx`, size: 652184281, sha256: 'acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247' },
    { name: 'decoder.int8.onnx', url: `${PARAKEET}/decoder.int8.onnx`, size: 11845275, sha256: '179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e' },
    { name: 'joiner.int8.onnx', url: `${PARAKEET}/joiner.int8.onnx`, size: 6355277, sha256: '3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3' },
    { name: 'tokens.txt', url: `${PARAKEET}/tokens.txt`, size: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
  ],
}

export const VAD_MODEL = {
  id: 'silero-vad',
  label: 'Silero VAD',
  files: [
    { name: 'silero_vad.onnx', url: `${VAD}/silero_vad.onnx`, size: 1807522, sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28' },
  ],
}

export const DICTATION_MODELS = [SPEECH_MODEL, VAD_MODEL]
export const DICTATION_SOURCE = 'Hugging Face'
