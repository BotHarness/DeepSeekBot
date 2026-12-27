#import <React/RCTBackedTextInputDelegate.h>
#import <React/RCTUITextField.h>
#import <React/RCTUITextView.h>
#import <XCTest/XCTest.h>

typedef UIView<UITextInput> TextInput;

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
  BOOL _groupOpen;
}

- (void)setUp
{
  UIWindowScene *scene = nil;
  for (UIScene *each in UIApplication.sharedApplication.connectedScenes)
    if ([each isKindOfClass:UIWindowScene.class]) scene = (UIWindowScene *)each;
  XCTAssertNotNil(scene);
  _window = [[UIWindow alloc] initWithWindowScene:scene];
  _window.rootViewController = [UIViewController new];
  [_window makeKeyAndVisible];
  _delegate = [AllowEditing new];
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

- (UITextRange *)rangeIn:(TextInput *)input
{
  NSString *text = [self textOf:input];
  if (text.length == 0) return [input textRangeFromPosition:input.beginningOfDocument toPosition:input.endOfDocument];
  NSRange range = NSMakeRange([self pick:text.length], 0);
  range.length = [self pick:text.length - range.location + 1];
  range = [text rangeOfComposedCharacterSequencesForRange:range];
  UITextPosition *start = [input positionFromPosition:input.beginningOfDocument offset:(NSInteger)range.location];
  return [input textRangeFromPosition:start
                           toPosition:[input positionFromPosition:start offset:(NSInteger)range.length]];
}

- (void)set:(NSString *)text on:(TextInput *)input
{
  UIColor *color = [self pick:2] == 0 ? UIColor.labelColor : UIColor.redColor;
  NSDictionary *style = @{NSFontAttributeName : [UIFont systemFontOfSize:17], NSForegroundColorAttributeName : color};
  [(UITextView *)input setAttributedText:[[NSAttributedString alloc] initWithString:text attributes:style]];
}

- (void)step:(TextInput *)input
{
  NSUndoManager *undo = input.undoManager;
  switch ([self pick:9]) {
    case 0:
    case 1:
      [_steps addObject:@"type"];
      [input insertText:[self words:1 + [self pick:12]]];
      break;
    case 2:
      [_steps addObject:@"rewrite"];
      [input replaceRange:[self rangeIn:input] withText:[self words:[self pick:40]]];
      break;
    case 3:
    case 4: {
      NSString *text = [self words:[self pick:3] == 0 ? 0 : [self pick:80]];
      [_steps addObject:[NSString stringWithFormat:@"app sets %lu", (unsigned long)text.length]];
      [self set:text on:input];
      XCTAssertEqualObjects([self textOf:input], text, @"%@", _steps);
      break;
    }
    case 5:
      [_steps addObject:_groupOpen ? @"close group" : @"open group"];
      if (_groupOpen) [undo endUndoGrouping];
      else [undo beginUndoGrouping];
      _groupOpen = !_groupOpen;
      break;
    case 6:
      [_steps addObject:@"turn"];
      [self turn];
      break;
    case 7:
      if (_groupOpen || !undo.canUndo) break;
      [_steps addObject:@"undo"];
      [undo undo];
      break;
    default:
      if (_groupOpen || undo.groupingLevel > 0 || !undo.canRedo) break;
      [_steps addObject:@"redo"];
      [undo redo];
  }
}

- (void)finish:(TextInput *)input
{
  NSUndoManager *undo = input.undoManager;
  if (_groupOpen) [undo endUndoGrouping];
  _groupOpen = NO;
  [self turn];
  [_steps addObject:@"undo all"];
  for (int i = 0; i < 100 && undo.canUndo; i++) [undo undo];
  [self turn];
  [_steps addObject:@"redo all"];
  for (int i = 0; i < 100 && undo.canRedo; i++) [undo redo];
}

- (NSString *)firstFailureOf:(Class)type runs:(NSUInteger)runs
{
  for (NSUInteger run = 1; run <= runs; run++) {
    _seed = run * 0x9E3779B97F4A7C15ULL;
    _steps = [NSMutableArray new];
    _groupOpen = NO;
    @autoreleasepool {
      TextInput *input = [[type alloc] initWithFrame:CGRectMake(0, 80, 300, 200)];
      if ([input conformsToProtocol:@protocol(RCTBackedTextInputViewProtocol)])
        ((id<RCTBackedTextInputViewProtocol>)input).textInputDelegate = _delegate;
      [_window.rootViewController.view addSubview:input];
      XCTAssertTrue([input becomeFirstResponder]);
      NSString *failure = nil;
      @try {
        for (int i = 0; i < 25; i++) [self step:input];
        [self finish:input];
      } @catch (NSException *error) {
        failure = [NSString stringWithFormat:@"run %lu: %@: %@ after %@", (unsigned long)run, error.name, error.reason,
                                             [_steps componentsJoinedByString:@", "]];
      }
      [input resignFirstResponder];
      [input removeFromSuperview];
      if (failure) return failure;
    }
  }
  return nil;
}

- (void)testUndoNeverThrowsInAMultilineInput
{
  XCTAssertNil([self firstFailureOf:RCTUITextView.class runs:300]);
}

- (void)testUndoNeverThrowsInASingleLineInput
{
  XCTAssertNil([self firstFailureOf:RCTUITextField.class runs:300]);
}

- (void)testTheSameStepsBreakAPlainTextView
{
  NSString *failure = [self firstFailureOf:UITextView.class runs:300];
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
