mut brightness = 0;
while true {
  # The random numbers are the screen dimensions divided by 2 since that's the scale(?)
  let screen = grim -g $"(random int 0..1919),(random int 0..1199) 100x100" -t ppm - | ppmtopgm | pamsumm -mean -brief | into int
  let gamma = hyprctl hyprsunset gamma | into int
  let now_brightness = $screen * $gamma
  if (($now_brightness - $brightness | math abs) > 2550) {      # TODO calibrate threshold
    let target = $brightness / $screen
    let setpoint = $target * 0.5 + $gamma * 0.5
    hyprctl hyprsunset gamma ($setpoint | into int)
    $brightness = $setpoint * $screen
  } else {
    $brightness = $now_brightness
  }
  print $brightness
  sleep 0.8sec
}
