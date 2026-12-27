#import <React/RCTBackedTextInputDelegate.h>
#import <React/RCTUITextField.h>
#import <React/RCTUITextView.h>
#import <XCTest/XCTest.h>

typedef UIView<UITextInput> TextInput;
typedef void (^Edit)(TextInput *input);

@interface AllowEditing : NSObject <RCTBackedTextInputDelegate>
@end

@implementation AllowEditing
- (BOOL)textInputShouldBeginEditing
{
  return YES;
}

- (void)textInputDidBeginEditing
{
}

- (BOOL)textInputShouldEndEditing
{
  return YES;
}

- (void)textInputDidEndEditing
{
}

- (BOOL)textInputShouldReturn
{
  return YES;
}

- (void)textInputDidReturn
{
}

- (BOOL)textInputShouldSubmitOnReturn
{
  return NO;
}

- (NSString *)textInputShouldChangeText:(NSString *)text inRange:(NSRange)range
{
  return text;
}

- (void)textInputDidChange
{
}

- (void)textInputDidChangeSelection
{
}

@end

@interface TextInputUndoTests : XCTestCase
@end

@implementation TextInputUndoTests {
  UIWindow *_window;
  AllowEditing *_delegate;
  uint64_t _seed;
  NSMutableArray<NSString *> *_steps;
  NSMutableArray<Edit> *_edits;
  NSString *_startText;
  BOOL _groupOpen;
  BOOL _finishing;
  NSUInteger _restyle;
  NSMutableSet<NSString *> *_seen;
  NSString *_wrong;
}

- (void)setUp
{
  _delegate = [AllowEditing new];
  [self openWindow];
}

- (void)openWindow
{
  _window.hidden = YES;
  UIWindowScene *scene = nil;
  for (UIScene *each in UIApplication.sharedApplication.connectedScenes)
    if ([each isKindOfClass:UIWindowScene.class]) scene = (UIWindowScene *)each;
  XCTAssertNotNil(scene);
  _window = [[UIWindow alloc] initWithWindowScene:scene];
  _window.rootViewController = [UIViewController new];
  [_window makeKeyAndVisible];
}

- (void)tearDown
{
  _window.hidden = YES;
  _window = nil;
}

- (NSUInteger)pick:(NSUInteger)count
{
  _seed = _seed * 6364136223846793005ULL + 1442695040888963407ULL;
  return (NSUInteger)((_seed >> 33) % count);
}

- (void)turn
{
  [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.001]];
}

- (NSString *)words:(NSUInteger)length
{
  NSString *source = @"写作工具 undo keeps ranges 👍 inside the text it has now. ";
  NSMutableString *text = [NSMutableString new];
  while (text.length <= length) [text appendString:source];
  NSRange end = [text rangeOfComposedCharacterSequenceAtIndex:length];
  return [text substringToIndex:end.location];
}

- (NSString *)textOf:(TextInput *)input
{
  return [input textInRange:[input textRangeFromPosition:input.beginningOfDocument
                                              toPosition:input.endOfDocument]] ?: @"";
}

- (NSRange)rangeIn:(NSString *)text
{
  if (text.length == 0) return NSMakeRange(0, 0);
  NSRange range = NSMakeRange([self pick:text.length], 0);
  range.length = [self pick:text.length - range.location + 1];
  return [text rangeOfComposedCharacterSequencesForRange:range];
}

- (void)replace:(NSRange)range with:(NSString *)text in:(TextInput *)input
{
  UITextPosition *start = [input positionFromPosition:input.beginningOfDocument offset:(NSInteger)range.location];
  UITextPosition *end = [input positionFromPosition:start offset:(NSInteger)range.length];
  [input replaceRange:[input textRangeFromPosition:start toPosition:end] withText:text];
}

- (void)set:(NSString *)text on:(TextInput *)input
{
  UIColor *color = [self pick:2] == 0 ? UIColor.labelColor : UIColor.redColor;
  NSDictionary *style = @{NSFontAttributeName : [UIFont systemFontOfSize:17], NSForegroundColorAttributeName : color};
  [(UITextView *)input setAttributedText:[[NSAttributedString alloc] initWithString:text attributes:style]];
}

- (void)restyle:(TextInput *)input
{
  NSMutableParagraphStyle *line = [NSMutableParagraphStyle new];
  line.minimumLineHeight = line.maximumLineHeight = 20 + [self pick:6];
  NSDictionary *style = @{NSFontAttributeName : [UIFont systemFontOfSize:17], NSParagraphStyleAttributeName : line};
  NSString *text = [self textOf:input];
  [(UITextView *)input setAttributedText:[[NSAttributedString alloc] initWithString:text attributes:style]];
}

- (void)check:(TextInput *)input after:(NSString *)name
{
  NSString *text = [self textOf:input];
  if (!_wrong && ![_seen containsObject:text])
    _wrong = [NSString stringWithFormat:@"%@ at edit %lu gives \"%@\"", name, (unsigned long)_edits.count, text];
  [_seen addObject:text];
}

- (void)make:(Edit)edit named:(NSString *)name on:(TextInput *)input
{
  [_steps addObject:name];
  [_edits addObject:edit];
  edit(input);
}

- (void)step:(TextInput *)input
{
  NSUndoManager *undo = input.undoManager;
  if (_restyle > 0 && [self pick:4] == 0) {
    BOOL later = _restyle == 2;
    NSString *text = [self words:1 + [self pick:12]];
    [self make:^(TextInput *target) {
      [target insertText:text];
      if (later) [self turn];
    } named:later ? @"type, turn, app restyles" : @"type, app restyles" on:input];
    [self restyle:input];
    [_seen addObject:[self textOf:input]];
    return;
  }
  switch ([self pick:9]) {
    case 0:
    case 1: {
      NSString *text = [self words:1 + [self pick:12]];
      [self make:^(TextInput *target) { [target insertText:text]; } named:@"type" on:input];
      break;
    }
    case 2: {
      NSRange range = [self rangeIn:[self textOf:input]];
      NSString *text = [self words:[self pick:40]];
      [self make:^(TextInput *target) { [self replace:range with:text in:target]; } named:@"rewrite" on:input];
      break;
    }
    case 3:
    case 4: {
      NSString *text = [self words:[self pick:3] == 0 ? 0 : [self pick:80]];
      [_steps addObject:[NSString stringWithFormat:@"app sets %lu", (unsigned long)text.length]];
      [_edits addObject:^(TextInput *target) {
        NSString *current = [self textOf:target];
        if (![current isEqualToString:text]) [self replace:NSMakeRange(0, current.length) with:text in:target];
      }];
      [self set:text on:input];
      XCTAssertEqualObjects([self textOf:input], text, @"%@", _steps);
      break;
    }
    case 5: {
      BOOL opens = !_groupOpen;
      _groupOpen = opens;
      [self make:^(TextInput *target) {
        if (opens) [target.undoManager beginUndoGrouping];
        else [target.undoManager endUndoGrouping];
      } named:opens ? @"open group" : @"close group" on:input];
      break;
    }
    case 6: {
      [self make:^(TextInput *target) { [self turn]; } named:@"turn" on:input];
      break;
    }
    case 7: {
      if (_groupOpen || !undo.canUndo) break;
      [self make:^(TextInput *target) { [target.undoManager undo]; } named:@"undo" on:input];
      [self check:input after:@"undo"];
      break;
    }
    default: {
      if (_groupOpen || undo.groupingLevel > 0 || !undo.canRedo) break;
      [self make:^(TextInput *target) { [target.undoManager redo]; } named:@"redo" on:input];
      [self check:input after:@"redo"];
    }
  }
  [_seen addObject:[self textOf:input]];
  if (!_groupOpen && !undo.canUndo && !undo.canRedo) {
    _startText = [self textOf:input];
    [_edits removeAllObjects];
  }
}

- (void)finish:(TextInput *)input
{
  NSUndoManager *undo = input.undoManager;
  _finishing = YES;
  if (_groupOpen) [undo endUndoGrouping];
  [self turn];
  [_steps addObject:@"undo all"];
  for (int i = 0; i < 100 && undo.canUndo; i++) {
    [undo undo];
    [self check:input after:@"undo all"];
  }
  [self turn];
  [_steps addObject:@"redo all"];
  for (int i = 0; i < 100 && undo.canRedo; i++) {
    [undo redo];
    [self check:input after:@"redo all"];
  }
}

- (NSException *)exceptionOf:(Class)type during:(Edit)work
{
  TextInput *input = [[type alloc] initWithFrame:CGRectMake(0, 80, 300, 200)];
  if ([input conformsToProtocol:@protocol(RCTBackedTextInputViewProtocol)])
    ((id<RCTBackedTextInputViewProtocol>)input).textInputDelegate = _delegate;
  [_window.rootViewController.view addSubview:input];
  XCTAssertTrue([input becomeFirstResponder]);
  NSException *exception = nil;
  @try {
    work(input);
  } @catch (NSException *error) {
    exception = error;
  }
  [input resignFirstResponder];
  [input removeFromSuperview];
  if (exception) [self openWindow];
  return exception;
}

- (BOOL)isOverflow:(NSException *)error
{
  return [error.name isEqualToString:NSInternalInconsistencyException] &&
      [error.reason hasPrefix:@"Overflow in accumulation of selected range"];
}

- (NSUInteger)overflowingEditIn:(Class)plainType
{
  NSArray<Edit> *edits = [_edits copy];
  NSString *text = _startText;
  __block NSUInteger current = 0;
  NSException *error = [self exceptionOf:plainType during:^(TextInput *input) {
    [self set:text on:input];
    [self turn];
    for (Edit edit in edits) {
      current++;
      edit(input);
    }
    current = edits.count + 1;
    [self finish:input];
  }];
  return [self isOverflow:error] ? current : 0;
}

- (NSString *)firstFailureOf:(Class)type plain:(Class)plainType runs:(NSUInteger)runs
{
  NSMutableArray<NSNumber *> *tolerated = [NSMutableArray new];
  NSString *failure = nil;
  for (NSUInteger run = 1; run <= runs && !failure; run++) {
    _seed = run * 0x9E3779B97F4A7C15ULL;
    _steps = [NSMutableArray new];
    _edits = [NSMutableArray new];
    _startText = @"";
    _groupOpen = NO;
    _finishing = NO;
    _restyle = run % 3;
    _seen = [NSMutableSet setWithObject:@""];
    _wrong = nil;
    @autoreleasepool {
      NSException *error = [self exceptionOf:type during:^(TextInput *input) {
        for (int i = 0; i < 25; i++) [self step:input];
        [self finish:input];
      }];
      NSString *steps = [_steps componentsJoinedByString:@", "];
      if (_wrong && type != plainType) {
        failure = [NSString stringWithFormat:@"run %lu: %@ after %@", (unsigned long)run, _wrong, steps];
        break;
      }
      if (!error) continue;
      NSUInteger failed = _edits.count + (_finishing ? 1 : 0);
      NSUInteger plainFailed = [self isOverflow:error] ? [self overflowingEditIn:plainType] : 0;
      if (plainFailed == failed) {
        [tolerated addObject:@(run)];
        continue;
      }
      failure = [NSString stringWithFormat:@"run %lu: %@: %@ at edit %lu (plain input at %lu) after %@", (unsigned long)run,
                                           error.name, error.reason, (unsigned long)failed, (unsigned long)plainFailed, steps];
    }
  }
  NSLog(@"%@: %lu runs overflow in a plain %@ too: %@", type, (unsigned long)tolerated.count, plainType,
        [tolerated componentsJoinedByString:@", "]);
  return failure;
}

- (void)testUndoNeverThrowsInAMultilineInput
{
  XCTAssertNil([self firstFailureOf:RCTUITextView.class plain:UITextView.class runs:300]);
}

- (void)testUndoNeverThrowsInASingleLineInput
{
  XCTAssertNil([self firstFailureOf:RCTUITextField.class plain:UITextField.class runs:300]);
}

- (void)testTheSameStepsBreakAPlainTextView
{
  NSString *failure = [self firstFailureOf:UITextView.class plain:UITextView.class runs:300];
  XCTAssertTrue([failure containsString:@"NSRangeException"], @"%@", failure);
}

- (void)testUndoAfterASentMessageRestoresTheTextWhileAGroupIsOpen
{
  RCTUITextView *input = [[RCTUITextView alloc] initWithFrame:CGRectMake(0, 80, 300, 200)];
  input.textInputDelegate = _delegate;
  [_window.rootViewController.view addSubview:input];
  XCTAssertTrue([input becomeFirstResponder]);
  [input insertText:@"please fix this sentence"];
  [self turn];
  [input.undoManager beginUndoGrouping];
  [input replaceRange:[input textRangeFromPosition:input.beginningOfDocument toPosition:input.endOfDocument]
             withText:@"Please correct this sentence, which is longer now."];
  input.attributedText = nil;
  [input.undoManager endUndoGrouping];
  XCTAssertEqualObjects([self textOf:input], @"");
  [self turn];
  [input.undoManager undo];
  XCTAssertEqualObjects([self textOf:input], @"please fix this sentence");
}

- (void)testAnOwnEditCanStillBeUndoneWhenTheAppSetsTheSameText
{
  RCTUITextView *input = [[RCTUITextView alloc] initWithFrame:CGRectMake(0, 80, 300, 200)];
  input.textInputDelegate = _delegate;
  [_window.rootViewController.view addSubview:input];
  XCTAssertTrue([input becomeFirstResponder]);
  [input insertText:@"one"];
  [self turn];
  [input insertText:@" two"];
  input.attributedText = input.attributedText;
  [self turn];
  XCTAssertTrue(input.undoManager.canUndo);
  [input.undoManager undo];
  XCTAssertFalse([[self textOf:input] containsString:@"two"]);
}

@end
