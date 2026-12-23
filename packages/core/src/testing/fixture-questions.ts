/** Asks one question in a terminal, like `setup` does. `converse.test.ts` closes that terminal. */
import { untilEnded } from '../operator/converse';
import { line, terminalConversation } from '../operator/terminal';

await untilEnded(
  (_end, signal) => terminalConversation('fixture', signal),
  async (person) => {
    try {
      const { apiId } = await person.keys(false);
      line(`answer ${apiId}`);
    } finally {
      // `login` starts the service again here.
      const marker = process.argv[2];
      if (marker) await Bun.write(marker, 'cleaned up');
    }
  },
);
