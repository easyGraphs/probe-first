/**
 * What the server loads to run circuits for agents: the component library, registered as a side
 * effect of importing it, and the workspace that works on a circuit.
 */
import '../components';
export { setCompiler } from '../components/mcu/compile';
export { Workspace, type Operation, type ScriptStep } from './workspace';
