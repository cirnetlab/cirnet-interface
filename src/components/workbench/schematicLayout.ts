/** Fit authored coordinates for display. Subtract exactly before rounding to pixels. */
export function fitSchematicCoordinates(positions: readonly [string, string][]) {
  const min = positions[0]?.map(BigInt) ?? [0n, 0n]
  const max = [...min]
  for (const position of positions) {
    position.forEach((coordinate, axis) => {
      const value = BigInt(coordinate)
      if (value < min[axis]) min[axis] = value
      if (value > max[axis]) max[axis] = value
    })
  }
  const width = Number(max[0] - min[0]), height = Number(max[1] - min[1])
  const scale = width || height ? Math.min(520 / (width || 1), 160 / (height || 1)) : 0.0001
  const position = ([x, y]: [string, string]): [number, number] => [
    (600 - width * scale) / 2 + Number(BigInt(x) - min[0]) * scale,
    (230 - height * scale) / 2 + Number(BigInt(y) - min[1]) * scale,
  ]
  return { position, scale }
}
