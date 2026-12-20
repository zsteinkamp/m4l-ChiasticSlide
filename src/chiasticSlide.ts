autowatch = 1
inlets = 1
outlets = 4

import { logFactory } from 'utils'

mgraphics.init()
mgraphics.relative_coords = 1

const debugLog = true
const log = logFactory({ outputLogs: debugLog })

setinletassist(0, '<Bang> to initialize, <Float> to fade.')
const MAX_PARAMS = 32
const OUTLET_VAL = 0
const OUTLET_IDS = 1
const OUTLET_CTL = 2
const OUTLET_PUSH = 3
setoutletassist(OUTLET_VAL, '<chain idx, val> Volume value for given chain.')
setoutletassist(
  OUTLET_IDS,
  '<chain idx, id, param_id> messages to map live.remote to device id param_id.'
)
setoutletassist(OUTLET_CTL, 'Control messages for parameter UI elements.')
setoutletassist(OUTLET_PUSH, 'Messages to live.push (Push 2/3 display).')

function parseColor(colorNum: number) {
  // jsui: draw  COLORS: 16725558, 10208397, 16725558
  return {
    r: ((colorNum >> 16) & 255) / 255.0,
    g: ((colorNum >> 8) & 255) / 255.0,
    b: (colorNum & 255) / 255.0,
  }
}

function adjustDeg(deg: number) {
  return 450 - deg
}

function polarToXY(deg: number, len: number) {
  const ret = { x: 0, y: 0 }
  const rads = adjustDeg(deg) * (Math.PI / 180)
  ret.y = Math.sin(rads) * len
  ret.x = Math.cos(rads) * len
  return ret
}

log('reloaded')

const state = {
  thisDevice: null as LiveAPI,
  lastPath: '' as string,
  pathCheckerTask: null as Task,
  children: [] as number[],
  colorObjs: [] as LiveAPI[],
  colors: [] as number[],
  constantPower: 0,
  curve: 1,
  maxVol: 1,
  minVol: 0,
  numChains: 0,
  parentObj: null as LiveAPI,
  pos: 0,
  status: '',
  type: '' as 'rack' | 'group',
  width: 90,
}

// Push 2/3 display (live.push, Live 13+). The parameter bank leaves encoder
// slots 4 and 5 empty, so the dial is centered in x = 360..600. Push draws its
// own rows above y = 23 and below y = 141.
const PUSH_W = 960
const PUSH_H = 160
const PUSH_BRIGHTNESS = 0.6 // full-strength colors are too bright on Push
const PUSH_DIAL: DialTarget = { x: 480, y: 82, scale: 60, yDir: 1, brightness: PUSH_BRIGHTNESS }
let pushLayer = null as MGraphics
let pushMatrix = null as JitterMatrix
const PUSH_FRAME_MS = 33
let pushEnabled = false
let pushPending = false
let pushTask = null as Task

// Where to draw the dial. jsui relative coords have y pointing up (yDir -1),
// an offscreen MGraphics is in pixels with y pointing down (yDir 1).
type DialTarget = {
  x: number
  y: number
  scale: number
  yDir: number
  brightness: number
}
const UI_DIAL: DialTarget = { x: 0, y: 0, scale: 1, yDir: -1, brightness: 1 }

function bang() {
  //log('INIT')
  setStatus('Initializing...')
  initialize()
}

function auto() {
  outlet(OUTLET_CTL, 'width', (360.0 / state.numChains) * (state.numChains - 1))
  outlet(OUTLET_CTL, 'curve', 1)
  outlet(OUTLET_CTL, 'minvol', 0)
  outlet(OUTLET_CTL, 'maxvol', 100)
  outlet(OUTLET_CTL, 'power', 1)
}
function auto2() {
  outlet(OUTLET_CTL, 'width', (360.0 / state.numChains) * 2)
  outlet(OUTLET_CTL, 'curve', 0.5)
  outlet(OUTLET_CTL, 'minvol', 0)
  outlet(OUTLET_CTL, 'maxvol', 100)
  outlet(OUTLET_CTL, 'power', 1)
}

function draw() {
  mgraphics.redraw()
  queuePushFrame()
}

const CANVAS_W = 169
const CANVAS_H = 169
const TAU = 2 * Math.PI

function deg2rad(deg: number) {
  return (deg * Math.PI) / 180
}

function paint() {
  const bgColor = max.getcolor('live_lcd_bg')
  mgraphics.set_source_rgb(bgColor)
  mgraphics.rectangle(-1.0, 1, 2, 2)
  mgraphics.fill()

  drawDial(mgraphics, UI_DIAL, bgColor)

  mgraphics.set_source_rgb(max.getcolor('live_lcd_title'))
  mgraphics.move_to(-0.95, -0.95)
  mgraphics.set_font_size(8)
  mgraphics.text_path(state.status)
  mgraphics.fill()
}

// Send frames when something changes (and once a second from checkPath), at most
// one per PUSH_FRAME_MS. Don't wait
// for live.push to ask for them: its outlets stay silent in Live 13.0b31.
function queuePushFrame() {
  if (!pushEnabled || pushPending) {
    return
  }
  pushPending = true
  if (!pushTask) {
    pushTask = new Task(pushFrame)
  }
  pushTask.schedule(PUSH_FRAME_MS)
}

function pushFrame() {
  pushPending = false

  if (!pushLayer) {
    // @types/maxmsp lacks the MGraphics(w, h) and Image(mgraphics) constructors
    pushLayer = new (MGraphics as any)(PUSH_W, PUSH_H)
    pushMatrix = new JitterMatrix(4, 'char', PUSH_W, PUSH_H)
  }

  const bgColor = [0, 0, 0, 1]
  pushLayer.set_source_rgba(bgColor)
  pushLayer.rectangle(0, 0, PUSH_W, PUSH_H)
  pushLayer.fill()

  if (state.status) {
    pushLayer.set_source_rgb(dim([1, 1, 1], PUSH_BRIGHTNESS))
    pushLayer.select_font_face('Arial')
    pushLayer.set_font_size(12)
    const textWidth = (pushLayer.text_measure(state.status) as any)[0]
    pushLayer.move_to(PUSH_DIAL.x - textWidth / 2, PUSH_DIAL.y + 4)
    pushLayer.text_path(state.status)
    pushLayer.fill()
  } else {
    drawDial(pushLayer, PUSH_DIAL, bgColor)
  }

  const image = new Image(pushLayer as any)
  image.tonamedmatrix(pushMatrix.name)
  image.freepeer()
  outlet(OUTLET_PUSH, 'jit_matrix', pushMatrix.name)
}

// Only Live 13+ can show a custom display on Push
function enablePushDisplay() {
  const app: any = new LiveAPI(() => {}, 'live_app')
  if (parseInt(app.call('get_major_version')) >= 13) {
    pushEnabled = true
    outlet(OUTLET_PUSH, 'display', 1)
    queuePushFrame()
  }
}

// Lower the brightness (luma) but keep the differences between r, g and b.
// Scaling the channels instead makes the colors look washed out on Push.
function dim(rgb: number[], brightness: number) {
  const luma = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]
  const drop = luma * (1 - brightness)
  return [
    Math.max(0, rgb[0] - drop),
    Math.max(0, rgb[1] - drop),
    Math.max(0, rgb[2] - drop),
  ]
}

function drawDial(g: MGraphics, target: DialTarget, bgColor: number[]) {
  const toX = (x: number) => target.x + x * target.scale
  const toY = (y: number) => target.y - y * target.scale * target.yDir
  const len = (n: number) => n * target.scale
  const setColor = (rgb: number[]) =>
    g.set_source_rgb(dim(rgb, target.brightness))

  const DIAL_WIDTH = 0.65
  const halfW = state.width / 2.0
  const adjPos = (270 + state.pos) % 360
  const adjRad = deg2rad(adjPos)
  const startPos = adjPos - halfW
  const endPos = adjPos + halfW
  const startRad = deg2rad(startPos)
  const endRad = deg2rad(endPos)

  // minvol circle
  if (state.minVol) {
    setColor(max.getcolor('live_lcd_control_fg'))
    g.arc(target.x, target.y, len(DIAL_WIDTH), 0, TAU)
    g.fill()
    setColor(bgColor)
    g.arc(
      target.x,
      target.y,
      len(DIAL_WIDTH * (1 - calcVolumeAt((state.pos + 180) % 360))),
      0,
      TAU
    )
    g.fill()
  }

  // nubbin
  const NUBBIN_DIA = 0.15
  setColor(max.getcolor('live_lcd_control_fg_alt'))
  const adjX = 0.85 * DIAL_WIDTH * Math.cos(adjRad)
  const adjY = 0.85 * DIAL_WIDTH * Math.sin(-adjRad)
  g.arc(toX(adjX), toY(adjY), len(NUBBIN_DIA), 0, TAU)
  g.fill()

  // width shape (arc + curve viz)
  setColor(max.getcolor('live_lcd_control_fg'))
  g.arc(target.x, target.y, len(DIAL_WIDTH), startRad, endRad)

  const sampleStartPos = state.pos - halfW
  const sampleEndPos = state.pos + halfW

  const distance = Math.abs(sampleStartPos - sampleEndPos)
  const STEPS = 80
  for (
    let samplePos = sampleEndPos;
    samplePos >= sampleStartPos;
    samplePos -= distance / STEPS
  ) {
    const sampleRad = deg2rad((270 + samplePos) % 360) // need to adjust for plotted points
    const volume = calcVolumeAt(samplePos)
    //log('VOLUME: ' + volume + ' POS: ' + samplePos)
    const sampleX = DIAL_WIDTH * (1 - volume) * Math.cos(sampleRad)
    const sampleY = DIAL_WIDTH * (1 - volume) * Math.sin(-sampleRad)
    g.line_to(toX(sampleX), toY(sampleY))
  }
  const startX = DIAL_WIDTH * Math.cos(startRad)
  const startY = DIAL_WIDTH * Math.sin(-startRad)
  g.line_to(toX(startX), toY(startY))
  g.fill()

  // outer arc
  setColor(max.getcolor('live_lcd_control_fg_alt'))
  g.arc(target.x, target.y, len(DIAL_WIDTH), startRad, endRad)
  g.set_line_width(len(0.03))
  g.stroke()

  // center circle
  setColor(max.getcolor('live_lcd_frame'))
  g.arc(target.x, target.y, len(0.1), 0, TAU)
  g.fill()

  // balls
  const BALL_DIST = 0.85
  const ballIncr = 360.0 / state.numChains
  const BALL_RADIUS = 0.1
  for (let i = 0; i < state.numChains; i++) {
    //log('BALL ' + i + ': ' + ballIncr * i)
    const color = parseColor(state.colors[i])
    //log('COLOR: ' + JSON.stringify(color))
    const pos = polarToXY(ballIncr * i, BALL_DIST)
    const volume = calcVolumeAt(ballIncr * i)
    // spoke stroke
    //g.move_to(0, 0)
    //g.set_source_rgb(max.getcolor('live_lcd_frame'))
    //g.line_to(pos.x, pos.y)
    //g.set_line_width(0.01)
    //g.stroke()
    //g.move_to(0, 0)
    setColor([color.r, color.g, color.b])
    g.arc(
      toX(pos.x),
      toY(pos.y),
      len(BALL_RADIUS * volume + BALL_RADIUS * 0.25),
      0,
      TAU
    )
    g.fill()
  }
}

function setStatus(status: string) {
  state.status = status
  draw()
}

function pos(val: number) {
  //log('FLOAT: ' + val)
  state.pos = val
  draw()
  updateVolumes()
}

function minVol(val: number) {
  //log('FLOAT: ' + val)
  state.minVol = val / 100
  draw()
  updateVolumes()
}

function maxVol(val: number) {
  //log('FLOAT: ' + val)
  state.maxVol = val / 100
  draw()
  updateVolumes()
}

function width(val: number) {
  //log('WIDTH: ' + val)
  state.width = val
  draw()
  updateVolumes()
}

function constantPower(val: number) {
  state.constantPower = val
  draw()
  updateVolumes()
}

function curve(val: number) {
  state.curve = val
  draw()
  updateVolumes()
}

function lerp(val: number, min: number, max: number, curve: number) {
  const ret = Math.min(min, max) + Math.abs(max - min) * val ** curve
  //log('VAL=' + val + ' CURVE=' + curve + ' VALC=' + (val ** curve) + ' MIN=' + min + ' MAX=' + max + ' RET=' + ret)
  return ret
}

function calcVolumeAt(inPos: number) {
  const halfW = state.width / 2.0
  let delta = Math.abs(state.pos - inPos)
  if (delta > 180) {
    delta = 360 - delta
  }
  let volume = Math.max(1 - delta / halfW, 0)

  volume = lerp(volume, state.minVol, state.maxVol, state.curve)
  // constant power volume adjustment
  if (state.constantPower) {
    volume = Math.sin((volume * Math.PI) / 2)
  }

  return volume
}

function updateVolumes() {
  const halfW = state.width / 2.0
  const ballIncr = 360.0 / state.numChains
  for (var i = 0; i < state.numChains; i++) {
    const ballPos = ballIncr * i
    const volume = calcVolumeAt(ballPos)
    //log('VOLUME: ' + volume)
    outlet(OUTLET_VAL, [i + 1, volume * 0.85])
  }
}

function trackColorCallback(slot: number, iargs: IArguments) {
  //log('TRACK COLOR CALLBACK')
  const args = arrayfromargs(iargs)
  //log('TRACKCOLOR', args)
  if (args[0] === 'color') {
    state.colors[slot] = args[1]
    draw()
  }
}

function getChainIdsOf(rackObj: LiveAPI) {
  //log('NUMCHAINS: ' + prevDevice.get('chains').length)
  const chains = rackObj.get('chains')

  if (!chains) {
    return []
  }
  return chains.filter((e: any) => e !== 'id')
}

function getRackDevicePaths(thisDevice: LiveAPI, volumeDevicePaths: string[]) {
  var thisDevicePathTokens = thisDevice.unquotedpath.split(' ')
  var tokenLen = thisDevicePathTokens.length
  var thisDeviceNum = parseInt(thisDevicePathTokens[tokenLen - 1])

  //log(
  //  'GRDP: id=' +
  //    thisDevice.id +
  //    ' len=' +
  //    tokenLen +
  //    ' devNum=' +
  //    thisDeviceNum
  //)

  if (isNaN(thisDeviceNum)) {
    setStatus('ERROR: NaN device num :(')
    return
  }
  if (thisDeviceNum === 0) {
    // will not be first device if following a rack
    return
  }

  //log('DEVICENUM = ' + thisDeviceNum)

  var prevDevicePath =
    thisDevicePathTokens.slice(0, tokenLen - 1).join(' ') +
    ' ' +
    (thisDeviceNum - 1)
  //log('PREVDEVICEPATH=' + prevDevicePath)

  var prevDevice = new LiveAPI(() => {}, prevDevicePath)
  if (!prevDevice.get('can_have_chains')) {
    // prev device needs to support chains
    return
  }
  const chains = prevDevice.get('chains')
  if (!chains) {
    // no chains
    return
  }

  //log('NUMCHAINS: ' + prevDevice.get('chains').length)
  state.parentObj = prevDevice
  const chainIds = getChainIdsOf(prevDevice)
  state.children = chainIds

  //log('CHAINIDS: ' + chainIds.join(', '))

  for (let i = 0; i < chainIds.length; i++) {
    const chainId = chainIds[i]
    const chainObj = new LiveAPI(
      (iargs: IArguments) => trackColorCallback(i, iargs),
      'id ' + chainId
    )
    chainObj.property = 'color'
    var currChainPath = chainObj.unquotedpath + ' mixer_device volume'
    //log('CURR_CHAIN_PATH=' + currChainPath)

    state.colorObjs.push(chainObj)
    state.colors.push(chainObj.get('color'))
    // jsui: initialize  PATHS: "" mixer_device volume, "live_set tracks 6 devices 0 chains 1" mixer_device volume, "live_set tracks 6 devices 0 chains 2" mixer_device volume
    volumeDevicePaths.push(currChainPath)
  }
}

function getChildTracksOf(parentTrack: LiveAPI) {
  const parentId = parentTrack.id.toString()
  const api = new LiveAPI(() => {}, 'live_set')
  const trackCount = api.getcount('tracks')
  //log('TRACK COUNT: ' + trackCount)
  const childIds: number[] = []

  for (var index = 0; index < trackCount; index++) {
    api.path = 'live_set tracks ' + index
    //log('GROUP TRACK: ' + api.get('group_track'))
    if (parseInt(api.get('group_track')[1]) === parseInt(parentId)) {
      childIds.push(api.id)
      //log('FOUND CHILD: ' + api.id + ' = ' + api.unquotedpath + ' mixer_device volume')
    }
  }

  return childIds
}

// called periodically to monitor changes in child tracks/chains
function checkChildren() {
  if (!state.parentObj) {
    return
  }
  let currChildren = null as number[]

  if (state.type === 'group') {
    currChildren = getChildTracksOf(state.parentObj)
  } else if (state.type === 'rack') {
    currChildren = getChainIdsOf(state.parentObj)
  }
  if (!currChildren) {
    return
  }
  if (
    state.children.length === currChildren.length &&
    state.children.every(function (value, index) {
      return value === currChildren[index]
    })
  ) {
    // no change, arrays are the same
    return
  }
  // change in group track population
  //log("Change in children detected; Initializing...")
  initialize()
}

function getGroupTrackPaths(thisDevice: LiveAPI, volumeDevicePaths: string[]) {
  //log('GET GROUP TRACK PATHS')
  const thisTrack = new LiveAPI(() => {}, thisDevice.get('canonical_parent'))

  //log('THIS TRACK: ' + thisTrack.id + ' ' + thisTrack.get("name"))
  if (thisTrack.get('is_foldable')) {
    // THIS IS A GROUP TRACK
    //log('GROUP TRACK')
    state.parentObj = thisTrack
    state.children = getChildTracksOf(thisTrack)
    //log('CHILDREN: ' + state.children)
    for (let i = 0; i < state.children.length; i++) {
      const childTrackId = state.children[i]
      const childTrack = new LiveAPI(
        (iargs: IArguments) => trackColorCallback(i, iargs),
        'id ' + childTrackId
      )
      //log('GROUP TRACK: ' + childTrack.get('group_track'))
      volumeDevicePaths.push(childTrack.unquotedpath + ' mixer_device volume')
      state.colors.push(childTrack.get('color'))
      childTrack.property = 'color'
      state.colorObjs.push(childTrack)
      //log('FOUND CHILD: ' + api.id + ' = ' + api.unquotedpath + ' mixer_device volume')
    }
  }
}

// runs once a second
function checkPath(args: IArguments) {
  //log('PATH CHeECK')
  // Resend the Push frame even if nothing changed: one sent before Push is ready
  // is lost, and live.push doesn't tell us when that is.
  queuePushFrame()
  if (state.thisDevice) {
    if (!state.lastPath) {
      state.lastPath = state.thisDevice.path
      return
    }
    if (state.thisDevice.path !== state.lastPath) {
      //log('PATH CHANGE')
      state.lastPath = state.thisDevice.path
      doInit()
    }
  }
}

function initialize() {
  var t = new Task(doInit)
  t.schedule(1)
  if (state.pathCheckerTask) {
    state.pathCheckerTask.cancel()
  }
  state.pathCheckerTask = new Task(checkPath)
  state.pathCheckerTask.interval = 1000
  state.pathCheckerTask.repeat(null)
}
function doInit() {
  //log('INITIALIZzzzzzE')
  if (!state.thisDevice) {
    state.thisDevice = new LiveAPI(() => {}, 'this_device')
  }
  //log('THIS DEVICE id=' + state.thisDevice.id)
  enablePushDisplay()
  state.parentObj = null
  state.numChains = 0
  state.colors = []
  state.colorObjs = []

  // populate volumeDevicePaths either from a rack device (instrument or effect)
  // or as the parent of a track group
  var volumeDevicePaths: string[] = []
  state.type = 'rack'
  getRackDevicePaths(state.thisDevice, volumeDevicePaths)
  if (volumeDevicePaths.length === 0) {
    getGroupTrackPaths(state.thisDevice, volumeDevicePaths)
    state.type = 'group'
  }

  //log('PATHS: ' + volumeDevicePaths.join(', '))

  // properly let go of devices for existing live.remote~ objects
  for (var i = 0; i < MAX_PARAMS; i++) {
    outlet(OUTLET_IDS, [i + 1, 'id', 0])
    //log('REMOVED ' + (i + 1))
  }

  const lookupApi = new LiveAPI(() => {}, 'live_set')
  let currChain
  for (currChain = 0; currChain < volumeDevicePaths.length; currChain++) {
    var currChainPath = volumeDevicePaths[currChain]
    lookupApi.path = currChainPath
    if (!lookupApi.path) {
      //log('last one okay!')
      break
    }
    const deviceParamId = lookupApi.id
    //log('PARAM_ID: ' + deviceParamId)
    outlet(OUTLET_IDS, [currChain + 1, 'id', deviceParamId])
  }

  if (currChain > 0) {
    setStatus('')
  } else {
    setStatus('ERR: Put me after a rack or in a group.')
  }
  state.numChains = currChain
  //log('CHAINS: ' + state.numChains)
  updateVolumes()
  draw()
}

// NOTE: This section must appear in any .ts file that is directuly used by a
// [js] or [jsui] object so that tsc generates valid JS for Max.
const module = {}
export = {}
