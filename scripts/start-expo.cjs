process.env.EXPO_NO_DEV_MENU ??= '1';
process.argv[1] = require.resolve('expo/bin/cli');
require(process.argv[1]);
