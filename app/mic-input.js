// Shared by the local input test and live capture. No recording or network I/O.
function micIssue(error) {
  switch (error?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "missing";
    case "NotReadableError":
    case "AbortError":
      return "busy";
    case "TimeoutError":
      return "timeout";
    default:
      return "unavailable";
  }
}

async function openMicrophoneInput(deviceId, active) {
  // A selected device must never silently switch to a different microphone.
  const source = deviceId ? { deviceId: { exact: deviceId } } : {};
  const microphone = (audio) => navigator.mediaDevices.getUserMedia({ audio });
  let stream;
  try {
    stream = await microphone({
      ...source,
      // Keep both sides of a stereo headset until the worklet selects the
      // signal. Forcing mono here can cancel opposite-polarity channels.
      channelCount: { ideal: 2 },
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
  } catch (error) {
    // A wake listener may be releasing the device. Some drivers also refuse
    // the processed stream. Retry once without optional constraints.
    if (micIssue(error) !== "busy" && error.name !== "OverconstrainedError")
      throw error;
    await new Promise((resolve) => setTimeout(resolve, 350));
    if (!active()) return null;
    stream = await microphone(deviceId ? source : true);
  }
  if (active()) return stream;
  stream.getTracks().forEach((track) => track.stop());
  return null;
}

// Use the same input routing and PCM conversion for the meter and live voice.
// The worklet writes only to its port, never to the speakers.
async function startMicPcm(context, stream, active, receive, failed) {
  await context.audioWorklet.addModule("audio.js");
  if (!active()) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.onprocessorerror = () => {
    if (active()) failed();
  };
  processor.port.onmessage = ({ data }) => {
    if (active()) receive(data);
  };
  context
    .createMediaStreamSource(stream)
    .connect(processor)
    .connect(context.destination);
  await context.resume();
}

function micPower(data) {
  let energy = 0;
  const samples = new Int16Array(data);
  for (const sample of samples) energy += sample * sample;
  return Math.sqrt(energy / samples.length) / 32768;
}
