// Dashboard only. No recorder, IPC, output speakers or model connection.
function microphoneCheck(button, meter, result, selected, refresh) {
  let run;
  const release = (stream) => stream?.getTracks().forEach((t) => t.stop());
  function stop(message = "") {
    if (!run) return;
    const current = run;
    run = null;
    clearTimeout(current.timeout);
    release(current.stream);
    current.context?.close().catch(() => {});
    button.textContent = "Test microphone";
    meter.hidden = true;
    meter.value = 0;
    result.textContent = message;
  }
  async function start() {
    if (run) return stop();
    const current = (run = {});
    button.textContent = "Stop test";
    result.textContent = "Waiting for microphone access…";
    current.timeout = setTimeout(
      () => stop("Check microphone permissions, then try again."),
      20000,
    );
    try {
      const stream = await openMicrophoneInput(
        selected?.(),
        () => run === current,
      );
      if (run !== current) return release(stream);
      current.stream = stream;
      refresh?.();
      const track = stream.getAudioTracks()[0];
      const disconnected = () => {
        if (run === current)
          stop("Microphone disconnected. Reconnect it and test again.");
      };
      if (!track || track.readyState === "ended") return disconnected();
      track.onended = disconnected;
      const context = (current.context = new AudioContext({
        sampleRate: 16000,
      }));
      let heard = 0;
      await startMicPcm(
        context,
        stream,
        () => run === current,
        (data) => {
          const rms = micPower(data);
          meter.value = Math.min(100, Math.round(400 * Math.sqrt(rms)));
          if (rms >= 0.004) heard++;
        },
        () => stop("Could not process audio. Try another input."),
      );
      if (run !== current) return;
      result.textContent =
        "Speak now · " + (track.label || "Default microphone");
      meter.hidden = false;
      clearTimeout(current.timeout);
      current.timeout = setTimeout(
        () =>
          stop(
            heard >= 8
              ? "Microphone is picking up sound."
              : "No clear signal. Try another audio input or check the mute switch and input level.",
          ),
        6000,
      );
    } catch (error) {
      if (run !== current) return;
      stop(
        {
          denied:
            "Allow microphone access for desktop apps in privacy settings.",
          missing:
            "Microphone not found. Reconnect it or select another input.",
          busy: "Microphone busy. Close other audio apps or try another input.",
        }[micIssue(error)] ||
          "Microphone unavailable. Check your input settings.",
      );
    }
  }
  button.onclick = start;
  return stop;
}
