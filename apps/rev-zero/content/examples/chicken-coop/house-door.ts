// The door to clean the house by, where it is when it is closed.
import { coop, defaultParams as sizes } from './coop';

export const defaultParams = sizes;

export default function main(params = defaultParams) {
  return coop(params).filter(({ name }) => name === 'House door');
}
